// سيرفر لوحة التحكم والـAPI — Node خالص بدون أي حزمة خارجية.
// كل زر في اللوحة ينادي مسار هنا، وكل مسار ينفّذ عملًا حقيقيًا على المحرك.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { buildEngine } from "./engine.mjs";
import { AGENTS, getAgent } from "../agents/registry.mjs";
import { SENSITIVE_ACTIONS } from "./policies.mjs";
import { makeBackup, verifyRestore, listBackups } from "../scripts/backup.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(here, "..", "public");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function send(res, status, body, headers = {}) {
  const isText = typeof body === "string";
  const payload = isText ? body : JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "content-type": isText ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...headers,
  });
  res.end(payload);
}

function readBody(req, limitBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > limitBytes) { reject(new Error("حجم الطلب كبير")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error("JSON غير صالح")); }
    });
    req.on("error", reject);
  });
}

function serveStatic(res, urlPath) {
  const clean = decodeURIComponent(urlPath.split("?")[0]);
  const rel = clean === "/" ? "index.html" : clean.replace(/^\/+/, "");
  const full = path.resolve(PUBLIC_DIR, rel);
  if (!full.startsWith(PUBLIC_DIR)) return send(res, 403, "ممنوع");
  if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    const fallback = path.join(PUBLIC_DIR, "index.html");
    if (clean.startsWith("/api/")) return send(res, 404, { error: "مسار غير موجود" });
    if (!fs.existsSync(fallback)) return send(res, 404, "الصفحة غير موجودة");
    return send(res, 200, fs.readFileSync(fallback, "utf8"), { "content-type": MIME[".html"] });
  }
  const ext = path.extname(full).toLowerCase();
  const data = fs.readFileSync(full);
  res.writeHead(200, {
    "content-type": MIME[ext] || "application/octet-stream",
    "content-length": data.length,
    "cache-control": ext === ".html" ? "no-store" : "public, max-age=300",
    "x-content-type-options": "nosniff",
    "service-worker-allowed": "/",
  });
  res.end(data);
}

export function createServer({ engine, adminToken, env = process.env } = {}) {
  const e = engine || buildEngine({ env });
  const token = adminToken || env.ADMIN_TOKEN || crypto.randomBytes(18).toString("hex");
  const startedAt = new Date().toISOString();

  function authorized(req, url) {
    const header = req.headers["authorization"] || "";
    const bearer = header.startsWith("Bearer ") ? header.slice(7) : "";
    const supplied = bearer || req.headers["x-admin-token"] || url.searchParams.get("token") || "";
    if (!supplied) return false;
    const a = Buffer.from(String(supplied));
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  async function status() {
    const st = await e.orchestrator.status();
    const ai = await e.router.status();
    const stop = e.settings ? await e.settings.emergencyStop() : { enabled: false };
    const agentStates = {};
    if (e.settings) for (const a of AGENTS) agentStates[a.id] = (await e.settings.agentState(a.id)).enabled;
    const backups = listBackups(env.BACKUP_DIR || "backups").slice(0, 5);
    const videosFile = "public/data/videos.json";
    let videos = { total: 0, offline_ready: 0 };
    try {
      const v = JSON.parse(fs.readFileSync(videosFile, "utf8"));
      const items = v.items || v;
      videos = { total: items.length, offline_ready: items.filter((i) => i.rights === "owned" || i.rights === "licensed" || i.rights === "permitted").length };
    } catch { /* لا ملف بعد */ }
    return {
      server: { started_at: startedAt, uptime_s: Math.round((Date.now() - Date.parse(startedAt)) / 1000) },
      emergency_stop: stop,
      agents: st.agents.map((a) => ({ ...a, enabled: agentStates[a.id] !== false && a.enabled })),
      tasks: st.tasks,
      approvals: st.approvals,
      ai,
      backups,
      videos,
      sensitive_actions: [...SENSITIVE_ACTIONS],
      site: { url: "https://tahmaamin333-crypto.github.io/elayat-education/", name: "بوابة إدارة العياط التعليمية" },
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;
    const method = req.method || "GET";

    try {
      if (!p.startsWith("/api/")) {
        if (method !== "GET" && method !== "HEAD") return send(res, 405, { error: "طريقة غير مسموحة" });
        return serveStatic(res, p);
      }

      // فحص الصحة متاح بدون توكن (لا يكشف بيانات)
      if (p === "/api/health") return send(res, 200, { ok: true, started_at: startedAt });

      if (!authorized(req, url)) return send(res, 401, { error: "توكن الإدارة مطلوب أو غير صحيح" });

      if (p === "/api/status" && method === "GET") return send(res, 200, await status());
      if (p === "/api/agents" && method === "GET") {
        const states = {};
        for (const a of AGENTS) states[a.id] = e.settings ? await e.settings.agentState(a.id) : { enabled: true };
        return send(res, 200, { agents: AGENTS.map((a) => ({ ...a, state: states[a.id] })) });
      }
      let m = p.match(/^\/api\/agents\/([^/]+)\/state$/);
      if (m && method === "POST") {
        const body = await readBody(req);
        const state = await e.settings.setAgentEnabled(m[1], { enabled: Boolean(body.enabled), by: body.by || "لوحة التحكم" });
        return send(res, 200, { ok: true, agent: m[1], state });
      }
      if (p === "/api/emergency" && method === "POST") {
        const body = await readBody(req);
        const out = await e.settings.setEmergencyStop({ enabled: Boolean(body.enabled), by: body.by || "لوحة التحكم", note: body.note || "" });
        return send(res, 200, { ok: true, emergency_stop: out });
      }
      if (p === "/api/dispatch" && method === "POST") {
        const body = await readBody(req);
        if (!body.request || String(body.request).trim().length < 3) return send(res, 400, { error: "اكتب الطلب" });
        const out = await e.orchestrator.dispatch({ request: String(body.request), requested_by: body.by || "لوحة التحكم" });
        if (body.run) for (const t of out.tasks) await e.orchestrator.runTask(t.task_id);
        return send(res, 200, { ok: true, ...out });
      }
      if (p === "/api/tasks" && method === "POST") {
        const body = await readBody(req);
        const { task } = await e.orchestrator.createTask({
          title: body.title, kind: body.kind, agent_id: body.agent_id,
          payload: body.payload || {}, note: body.note || "", requested_by: body.by || "لوحة التحكم",
        });
        if (body.run !== false) await e.orchestrator.runTask(task.id);
        return send(res, 200, { ok: true, task: await e.store.get("tasks", task.id) });
      }
      if (p === "/api/tasks" && method === "GET") {
        const rows = (await e.store.all("tasks")).sort((a, b) => (b.created_at || "").localeCompare(a.created_at || "")).slice(0, 100);
        return send(res, 200, { count: rows.length, tasks: rows });
      }
      m = p.match(/^\/api\/tasks\/([^/]+)\/run$/);
      if (m && method === "POST") return send(res, 200, { ok: true, ...(await e.orchestrator.runTask(m[1])) });
      if (p === "/api/queue/run" && method === "POST") {
        const body = await readBody(req);
        return send(res, 200, { ok: true, results: await e.orchestrator.runQueue({ limit: body.limit || 5 }) });
      }
      if (p === "/api/approvals" && method === "GET") {
        return send(res, 200, { approvals: await e.approvals.list({ status: url.searchParams.get("status") || undefined }) });
      }
      m = p.match(/^\/api\/approvals\/([^/]+)$/);
      if (m && method === "POST") {
        const body = await readBody(req);
        if (!body.decision) return send(res, 400, { error: "decision مطلوب (approved أو rejected)" });
        const out = await e.approvals.decide({ id: m[1], decision: body.decision, by: body.by || "لوحة التحكم", note: body.note || "" });
        return send(res, 200, { ok: true, ...out });
      }
      if (p === "/api/audit" && method === "GET") {
        return send(res, 200, { entries: e.audit.read(Number(url.searchParams.get("limit") || 100)), integrity: e.audit.verify() });
      }
      if (p === "/api/ai" && method === "GET") return send(res, 200, await e.router.status());
      if (p === "/api/videos" && method === "GET") {
        try {
          const v = JSON.parse(fs.readFileSync("public/data/videos.json", "utf8"));
          return send(res, 200, v);
        } catch { return send(res, 200, { items: [] }); }
      }
      if (p === "/api/backup" && method === "POST") {
        const out = await makeBackup({ store: e.store, dir: env.BACKUP_DIR || "backups" });
        e.audit.append({ event: "backup.created", file: out.file, docs: out.docs });
        return send(res, 200, { ok: true, ...out });
      }
      if (p === "/api/restore-verify" && method === "POST") {
        const body = await readBody(req);
        const out = await verifyRestore({ store: e.store, file: body.file, dir: env.BACKUP_DIR || "backups" });
        e.audit.append({ event: "restore.verified", file: out.file, ok: out.ok, docs: out.docs });
        return send(res, out.ok ? 200 : 500, out);
      }
      if (p === "/api/backups" && method === "GET") {
        return send(res, 200, { backups: listBackups(env.BACKUP_DIR || "backups") });
      }
      return send(res, 404, { error: "مسار غير موجود" });
    } catch (err) {
      return send(res, 400, { error: String(err.message || err) });
    }
  });

  server.adminToken = token;
  return server;
}

// تشغيل مباشر
if (process.argv[1] && process.argv[1].endsWith("server.mjs")) {
  const port = Number(process.env.PORT || 8787);
  const srv = createServer({});
  srv.listen(port, () => {
    const tokFile = "data/admin-token.txt";
    fs.mkdirSync("data", { recursive: true });
    fs.writeFileSync(tokFile, srv.adminToken, { mode: 0o600 });
    console.log(`لوحة التحكم شغالة على http://localhost:${port}/`);
    console.log(`توكن الإدارة محفوظ في ${tokFile} (أو من ADMIN_TOKEN في البيئة)`);
  });
}
