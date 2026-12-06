import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "../src/server.mjs";
import { buildEngine } from "../src/engine.mjs";
import { FileStore } from "../src/store.mjs";
import { AuditLog } from "../src/audit.mjs";
import { Router } from "../ai/router.mjs";
import { fakeProvider } from "./helpers.mjs";

const rules = JSON.parse(fs.readFileSync(new URL("../ai/routing/rules.json", import.meta.url), "utf8"));
const limits = JSON.parse(fs.readFileSync(new URL("../ai/policies/limits.json", import.meta.url), "utf8"));

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elayat-s-"));
  const store = new FileStore(path.join(dir, "data"));
  const router = new Router({ providers: { gemini: fakeProvider({ reply: "تقرير تجريبي" }) }, store, rules, limits, sleep: async () => {} });
  const env = { AUDIT_LOG: path.join(dir, "audit.jsonl"), BACKUP_DIR: path.join(dir, "backups") };
  const engine = buildEngine({ store, router, env, dirs: { reports: path.join(dir, "r"), outbox: path.join(dir, "o") } });
  const srv = createServer({ engine, adminToken: "secret-token-123", env });
  await new Promise((r) => srv.listen(0, r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (p, { method = "GET", body, token = "secret-token-123" } = {}) => {
    const res = await fetch(base + p, { method, headers: { "content-type": "application/json", ...(token ? { "x-admin-token": token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  return { srv, call, dir };
}

test("API: بدون توكن أو بتوكن خاطئ = 401، والصحة مفتوحة", async () => {
  const { srv, call } = await boot();
  assert.equal((await call("/api/status", { token: "" })).status, 401);
  assert.equal((await call("/api/status", { token: "wrong" })).status, 401);
  assert.equal((await call("/api/health", { token: "" })).status, 200);
  srv.close();
});

test("API: كل أزرار اللوحة تعمل فعليًا (إسناد، إيقاف وكيل، طوارئ، موافقة، نسخ، استعادة)", async () => {
  const { srv, call } = await boot();
  let r = await call("/api/status");
  assert.equal(r.status, 200);
  assert.equal(r.json.agents.length, 14);

  r = await call("/api/dispatch", { method: "POST", body: { request: "افحص روابط الموقع واكتب تقرير", run: true } });
  assert.equal(r.status, 200);
  assert.ok(r.json.tasks.length >= 1);

  r = await call("/api/tasks", { method: "POST", body: { title: "نشر خبر تجريبي", kind: "content.publish", agent_id: "content" } });
  assert.equal(r.json.task.status, "awaiting_approval");
  const ap = await call("/api/approvals?status=pending");
  assert.equal(ap.json.approvals.length, 1);
  r = await call(`/api/approvals/${ap.json.approvals[0].id}`, { method: "POST", body: { decision: "approved", by: "أمين" } });
  assert.equal(r.json.executed, true);

  r = await call("/api/agents/seo/state", { method: "POST", body: { enabled: false } });
  assert.equal(r.json.state.enabled, false);
  r = await call("/api/tasks", { method: "POST", body: { title: "ميتا", kind: "seo.meta", agent_id: "seo" } });
  assert.equal(r.status, 400);

  r = await call("/api/emergency", { method: "POST", body: { enabled: true, by: "أمين" } });
  assert.equal(r.json.emergency_stop.enabled, true);
  r = await call("/api/emergency", { method: "POST", body: { enabled: false, by: "أمين" } });

  r = await call("/api/backup", { method: "POST" });
  assert.equal(r.status, 200);
  assert.ok(r.json.docs > 0);
  r = await call("/api/restore-verify", { method: "POST", body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.compared, r.json.docs);

  r = await call("/api/audit");
  assert.equal(r.json.integrity.ok, true);
  srv.close();
});

test("الواجهة الثابتة تُخدم ولا تسمح بالخروج من مجلد public", async () => {
  const { srv } = await boot();
  const base = `http://127.0.0.1:${srv.address().port}`;
  const ok = await fetch(base + "/");
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /لوحة تحكم/);
  const bad = await fetch(base + "/..%2f..%2fpackage.json");
  assert.notEqual(bad.status, 200);
  srv.close();
});
