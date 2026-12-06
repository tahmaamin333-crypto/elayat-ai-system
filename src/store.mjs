// طبقة التخزين: FileStore للتشغيل المحلي والاختبارات، FirestoreStore لخطة Spark (REST، بدون مكتبات خارجية).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export class FileStore {
  constructor(dir) { this.dir = dir; fs.mkdirSync(dir, { recursive: true }); }
  #file(col) { return path.join(this.dir, `${col}.json`); }
  async all(col) {
    try { return JSON.parse(fs.readFileSync(this.#file(col), "utf8")); }
    catch (e) { if (e.code === "ENOENT") return []; throw e; }
  }
  async get(col, id) { return (await this.all(col)).find((r) => r.id === id) || null; }
  async query(col, pred) { return (await this.all(col)).filter(pred); }
  async put(col, doc) {
    if (!doc || !doc.id) throw new Error("doc.id مطلوب");
    const rows = await this.all(col);
    const i = rows.findIndex((r) => r.id === doc.id);
    const now = new Date().toISOString();
    if (i >= 0) rows[i] = { ...rows[i], ...doc, created_at: rows[i].created_at || now, updated_at: now };
    else rows.push({ created_at: now, updated_at: now, ...doc });
    const tmp = `${this.#file(col)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(rows, null, 2));
    fs.renameSync(tmp, this.#file(col));
    return doc;
  }
  async remove(col, id) {
    const rows = await this.all(col);
    const next = rows.filter((r) => r.id !== id);
    const tmp = `${this.#file(col)}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, this.#file(col));
    return rows.length !== next.length;
  }
}

// --- Firestore REST ---
const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "string") return { stringValue: v };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === "object") return { mapValue: { fields: encodeFields(v) } };
  throw new Error("نوع غير مدعوم في Firestore: " + typeof v);
}
export function encodeFields(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = encodeValue(v);
  return out;
}
export function decodeValue(v) {
  if (!v) return null;
  if ("nullValue" in v) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in v) return decodeFields(v.mapValue.fields || {});
  return null;
}
export function decodeFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) out[k] = decodeValue(v);
  return out;
}

export class FirestoreStore {
  // serviceAccount: { client_email, private_key, project_id }
  constructor({ serviceAccount, projectId, fetchImpl = fetch, baseUrl = "https://firestore.googleapis.com/v1" }) {
    this.sa = serviceAccount;
    this.projectId = projectId || serviceAccount?.project_id;
    if (!this.projectId) throw new Error("projectId مطلوب");
    this.fetch = fetchImpl;
    this.baseUrl = baseUrl;
    this.token = null;
    this.tokenExp = 0;
  }
  async #accessToken() {
    if (this.token && Date.now() < this.tokenExp - 60_000) return this.token;
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claim = b64url(JSON.stringify({
      iss: this.sa.client_email,
      scope: "https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token",
      iat: now, exp: now + 3600,
    }));
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(`${header}.${claim}`);
    const sig = b64url(signer.sign(this.sa.private_key));
    const res = await this.fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${header}.${claim}.${sig}` }),
    });
    if (!res.ok) throw new Error(`فشل الحصول على توكن Firestore: ${res.status} ${await res.text()}`);
    const json = await res.json();
    this.token = json.access_token;
    this.tokenExp = Date.now() + (json.expires_in || 3600) * 1000;
    return this.token;
  }
  #docsUrl(col, id) {
    const base = `${this.baseUrl}/projects/${this.projectId}/databases/(default)/documents/${encodeURIComponent(col)}`;
    return id ? `${base}/${encodeURIComponent(id)}` : base;
  }
  async all(col) {
    const token = await this.#accessToken();
    const rows = [];
    let pageToken = "";
    do {
      const url = `${this.#docsUrl(col)}?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
      const res = await this.fetch(url, { headers: { authorization: `Bearer ${token}` } });
      if (res.status === 404) return rows;
      if (!res.ok) throw new Error(`Firestore all(${col}): ${res.status} ${await res.text()}`);
      const json = await res.json();
      for (const d of json.documents || []) {
        const id = d.name.split("/").pop();
        rows.push({ id, ...decodeFields(d.fields) });
      }
      pageToken = json.nextPageToken || "";
    } while (pageToken);
    return rows;
  }
  async get(col, id) {
    const token = await this.#accessToken();
    const res = await this.fetch(this.#docsUrl(col, id), { headers: { authorization: `Bearer ${token}` } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Firestore get: ${res.status} ${await res.text()}`);
    const d = await res.json();
    return { id, ...decodeFields(d.fields) };
  }
  async query(col, pred) { return (await this.all(col)).filter(pred); }
  async put(col, doc) {
    if (!doc?.id) throw new Error("doc.id مطلوب");
    const token = await this.#accessToken();
    const now = new Date().toISOString();
    const existing = await this.get(col, doc.id);
    const body = { fields: encodeFields({ ...doc, created_at: existing?.created_at || now, updated_at: now }) };
    const res = await this.fetch(this.#docsUrl(col, doc.id), {
      method: "PATCH",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Firestore put: ${res.status} ${await res.text()}`);
    return doc;
  }
  async remove(col, id) {
    const token = await this.#accessToken();
    const res = await this.fetch(this.#docsUrl(col, id), { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
    if (res.status === 404) return false;
    if (!res.ok) throw new Error(`Firestore delete: ${res.status} ${await res.text()}`);
    return true;
  }
}

export function createStore({ mode, dir, serviceAccount } = {}) {
  const m = mode || process.env.STORE_MODE || (process.env.FIRESTORE_SA_JSON ? "firestore" : "file");
  if (m === "firestore") {
    const sa = serviceAccount || JSON.parse(process.env.FIRESTORE_SA_JSON || "null");
    if (!sa) throw new Error("FIRESTORE_SA_JSON غير موجود");
    return new FirestoreStore({ serviceAccount: sa, projectId: process.env.FIRESTORE_PROJECT_ID });
  }
  return new FileStore(dir || process.env.STORE_DIR || path.join(process.cwd(), "data"));
}
