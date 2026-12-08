// دالة Vercel: تمرر كل مسارات /api/* إلى سيرفر اللوحة نفسه بدون تغيير في المنطق.
// نظام ملفات Vercel مؤقت، فالحالة بتتحفظ على جيت هاب (ريبو خاص):
//   - أول ما الحاوية تقوم: نقرأ state.json من الريبو ونفكّه في /tmp.
//   - بعد أي طلب بيكتب (POST/DELETE...): نعمل snapshot ونرفعه قبل ما نرد على الطلب.
// لو التوكن مش مضبوط في الـenv، اللوحة بتشتغل عادي بس من غير تراكم للحالة.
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

// ---------- حفظ الحالة على جيت هاب ----------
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

async function hydrate() {
  if (!GH_TOKEN) { console.warn("[state] GH_STATE_TOKEN مش مضبوط — الحالة مش هتتراكم"); return; }
  try {
    const cur = await gh("GET");
    if (!cur || !cur.content) { console.log("[state] مفيش حالة محفوظة بعد"); return; }
    const state = JSON.parse(Buffer.from(cur.content, "base64").toString("utf8"));
    console.log(`[state] اتحمّلت ${restore(state)} ملفات من ${state.savedAt || "?"}`);
  } catch (e) {
    console.error("[state] hydrate failed:", e.message);
  }
}

async function persist() {
  if (!GH_TOKEN) return false;
  const content = Buffer.from(JSON.stringify(snapshot()), "utf8").toString("base64");
  for (let i = 0; i < 2; i++) {
    try {
      const cur = await gh("GET");
      await gh("PUT", {
        message: `حفظ حالة اللوحة ${new Date().toISOString()}`,
        content,
        branch: GH_BRANCH,
        ...(cur && cur.sha ? { sha: cur.sha } : {}),
      });
      return true;
    } catch (e) {
      console.error(`[state] persist ${i + 1} failed:`, e.message);
    }
  }
  return false;
}

await hydrate();

const server = createServer({});
server.on("clientError", (_err, socket) => { try { socket.destroy(); } catch { /* تجاهل */ } });

export default function handler(req, res) {
  const mutating = !["GET", "HEAD", "OPTIONS"].includes((req.method || "GET").toUpperCase());
  if (!mutating) return server.emit("request", req, res);
  const end = res.end.bind(res);
  let done = false;
  res.end = (...args) => {
    if (done) return end(...args);
    done = true;
    persist().catch(() => {}).finally(() => end(...args));
    return res;
  };
  return server.emit("request", req, res);
}
