// دالة Vercel: تمرر كل مسارات /api/* إلى سيرفر اللوحة نفسه بدون تغيير في المنطق.
// نظام ملفات Vercel مؤقت، فالحالة بتتحفظ في Vercel Blob (مخزن خاص):
//   - أول ما الحاوية تقوم: نقرأ elayat/state.json من الـBlob ونفكّه في /tmp.
//   - بعد أي طلب بيكتب (POST/DELETE...): نعمل snapshot ونرفعه قبل ما نرد على الطلب.
// احتياطي: لو BLOB_READ_WRITE_TOKEN مش موجود و GH_STATE_TOKEN موجود، بنستخدم ريبو جيت هاب الخاص.
import fs from "node:fs";
import path from "node:path";
import { createServer } from "../src/server.mjs";

const BASE = process.env.ELAYAT_WORK_DIR || "/tmp/elayat";
for (const d of ["data", "reports", "outbox", "backups"]) {
  try { fs.mkdirSync(`${BASE}/${d}`, { recursive: true }); } catch { /* موجود */ }
}
try { process.chdir(BASE); } catch { /* مش قادر — هنكمل بالمسارات المطلقة */ }

process.env.STORE_DIR = process.env.STORE_DIR || `${BASE}/data`;
process.env.AUDIT_LOG = process.env.AUDIT_LOG || `${BASE}/data/audit.jsonl`;
process.env.BACKUP_DIR = process.env.BACKUP_DIR || `${BASE}/backups`;

// ---------- إعدادات الحفظ ----------
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || "";
const BLOB_PATH = process.env.STATE_BLOB_PATH || "elayat/state.json";
const BLOB_STORE_ID = (process.env.BLOB_STORE_ID || BLOB_TOKEN.split("_")[3] || "").replace(/^store_/, "");
const BLOB_API = "https://vercel.com/api/blob";
const BLOB_BASE = `https://${BLOB_STORE_ID}.private.blob.vercel-storage.com`;

const GH_TOKEN = process.env.GH_STATE_TOKEN || process.env.GITHUB_STATE_TOKEN || "";
const GH_REPO = process.env.GH_STATE_REPO || "tahmaamin333-crypto/elayat-ai-state";
const GH_FILE = process.env.GH_STATE_PATH || "state.json";
const GH_BRANCH = process.env.GH_STATE_BRANCH || "main";
const GH_API = "https://api.github.com";

const MAX_BYTES = 900 * 1024;

function walk(dir, prefix) {
  const out = [];
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, `${prefix}${e.name}/`));
    else out.push({ rel: `${prefix}${e.name}`, full });
  }
  return out;
}

function snapshot() {
  const files = {};
  let total = 0;
  const take = (full, rel, tailLines) => {
    let buf;
    try { buf = fs.readFileSync(full); } catch { return; }
    if (tailLines) buf = Buffer.from(buf.toString("utf8").split("\n").slice(-tailLines).join("\n"), "utf8");
    if (total + buf.length > MAX_BYTES) return;
    total += buf.length;
    files[rel] = buf.toString("base64");
  };
  for (const f of walk(`${BASE}/data`, "data/")) take(f.full, f.rel, f.rel.endsWith("audit.jsonl") ? 400 : 0);
  const backups = walk(`${BASE}/backups`, "backups/").sort((a, b) => a.rel.localeCompare(b.rel)).slice(-2);
  for (const f of backups) take(f.full, f.rel, 0);
  return { version: 1, savedAt: new Date().toISOString(), files };
}

function restore(state) {
  let n = 0;
  for (const [rel, b64] of Object.entries((state && state.files) || {})) {
    const full = path.join(BASE, rel);
    try {
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, Buffer.from(b64, "base64"));
      n++;
    } catch { /* تجاهل الملف ده */ }
  }
  return n;
}

// ---------- Vercel Blob ----------
async function blobGet() {
  const res = await fetch(`${BLOB_BASE}/${BLOB_PATH}?cache=0`, {
    headers: { authorization: `Bearer ${BLOB_TOKEN}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Blob GET ${res.status}`);
  return await res.json();
}

async function blobPut(state) {
  const res = await fetch(`${BLOB_API}/?pathname=${encodeURIComponent(BLOB_PATH)}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${BLOB_TOKEN}`,
      "x-api-version": "13",
      "x-vercel-blob-store-id": BLOB_STORE_ID,
      "x-vercel-blob-access": "private",
      "x-content-type": "application/json",
      "x-add-random-suffix": "0",
      "x-allow-overwrite": "1",
      "x-cache-control-max-age": "0",
      "x-api-blob-request-id": `${BLOB_STORE_ID}:${Date.now()}:${Math.random().toString(16).slice(2)}`,
      "x-api-blob-request-attempt": "0",
    },
    body: JSON.stringify(state),
  });
  if (!res.ok) throw new Error(`Blob PUT ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return true;
}

// ---------- احتياطي: ريبو جيت هاب ----------
async function gh(method, body) {
  const url = `${GH_API}/repos/${GH_REPO}/contents/${GH_FILE}${method === "GET" ? `?ref=${GH_BRANCH}` : ""}`;
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${GH_TOKEN}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 404) return null;
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`GitHub ${method} ${res.status}: ${(json && json.message) || "خطأ"}`);
  return json;
}

// ---------- قراءة وكتابة الحالة ----------
async function loadState() {
  if (BLOB_TOKEN) return await blobGet();
  if (GH_TOKEN) {
    const cur = await gh("GET");
    if (!cur || !cur.content) return null;
    return JSON.parse(Buffer.from(cur.content, "base64").toString("utf8"));
  }
  return undefined; // مفيش أي مخزن مضبوط
}

async function saveState(state) {
  if (BLOB_TOKEN) return await blobPut(state);
  if (GH_TOKEN) {
    const content = Buffer.from(JSON.stringify(state), "utf8").toString("base64");
    const cur = await gh("GET");
    await gh("PUT", {
      message: `حفظ حالة اللوحة ${new Date().toISOString()}`,
      content,
      branch: GH_BRANCH,
      ...(cur && cur.sha ? { sha: cur.sha } : {}),
    });
    return true;
  }
  return false;
}

async function hydrate() {
  try {
    const state = await loadState();
    if (state === undefined) { console.warn("[state] مفيش مخزن مضبوط — الحالة مش هتتراكم"); return; }
    if (!state) { console.log("[state] مفيش حالة محفوظة بعد"); return; }
    console.log(`[state] اتحمّلت ${restore(state)} ملفات (${state.savedAt || "?"})`);
  } catch (e) {
    console.error("[state] hydrate failed:", e.message);
  }
}

async function persist() {
  try {
    await saveState(snapshot());
    return true;
  } catch (e) {
    console.error("[state] persist failed:", e.message);
    return false;
  }
}

await hydrate();
let lastSync = Date.now();
let inflight = 0;

// نسخة تانية من الحاوية ممكن تكون عندها حالة قديمة، فبنعيد القراءة من المخزن
// كل ما يعدّي ٣ ثواني من آخر مزامنة (بس لو مفيش طلب شغال في نفس اللحظة).
async function syncIfStale() {
  if (inflight > 0) return;
  if (Date.now() - lastSync < 3000) return;
  lastSync = Date.now();
  await hydrate();
}

const server = createServer({});
server.on("clientError", (_err, socket) => { try { socket.destroy(); } catch { /* تجاهل */ } });

export default async function handler(req, res) {
  await syncIfStale();
  const mutating = !["GET", "HEAD", "OPTIONS"].includes((req.method || "GET").toUpperCase());
  if (!mutating) return server.emit("request", req, res);
  inflight++;
  const end = res.end.bind(res);
  let done = false;
  res.end = (...args) => {
    if (done) return end(...args);
    done = true;
    persist().finally(() => { inflight--; lastSync = Date.now(); end(...args); });
    return res;
  };
  return server.emit("request", req, res);
}
