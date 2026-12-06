import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileStore } from "../src/store.mjs";
import { AuditLog } from "../src/audit.mjs";
import { Router } from "../ai/router.mjs";
import { createActions } from "../src/actions.mjs";
import { Approvals } from "../src/approvals.mjs";
import { createRunner } from "../src/runner.mjs";
import { Orchestrator } from "../src/orchestrator.mjs";
import { Settings } from "../src/settings.mjs";
import { fakeProvider } from "./helpers.mjs";

const rules = JSON.parse(fs.readFileSync(new URL("../ai/routing/rules.json", import.meta.url), "utf8"));
const limits = JSON.parse(fs.readFileSync(new URL("../ai/policies/limits.json", import.meta.url), "utf8"));

function makeEngine({ reply = "نتيجة تجريبية", provider } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "elayat-o-"));
  const store = new FileStore(path.join(dir, "data"));
  const audit = new AuditLog(path.join(dir, "audit.jsonl"));
  const p = provider || fakeProvider({ reply });
  const router = new Router({ providers: { gemini: p }, store, rules, limits, audit, sleep: async () => {} });
  const actions = createActions({ reportsDir: path.join(dir, "reports"), outboxDir: path.join(dir, "outbox") });
  const approvals = new Approvals({ store, audit, actions });
  const runner = createRunner({ router, audit });
  const settings = new Settings({ store, audit });
  const orchestrator = new Orchestrator({ store, audit, router, actions, approvals, runner, settings });
  return { dir, store, audit, router, actions, approvals, settings, orchestrator, provider: p };
}

test("مهمة تقرير: تُنفَّذ فعليًا ويُكتب ملف التقرير على القرص", async () => {
  const e = makeEngine();
  const { task } = await e.orchestrator.createTask({ title: "تقرير حالة الموقع", kind: "report.generate", agent_id: "website" });
  const res = await e.orchestrator.runTask(task.id);
  assert.equal(res.task.status, "done");
  assert.ok(fs.existsSync(res.task.artifact));
  assert.match(fs.readFileSync(res.task.artifact, "utf8"), /نتيجة تجريبية/);
});

test("الوكيل لا يستطيع نوع مهمة غير مخوّل له", async () => {
  const e = makeEngine();
  await assert.rejects(
    () => e.orchestrator.createTask({ title: "حذف كل شيء", kind: "data.delete", agent_id: "website" }),
    /غير مخوّل/,
  );
});

test("منع التكرار: نفس الطلب مرتين لا ينشئ مهمتين", async () => {
  const e = makeEngine();
  const a = await e.orchestrator.createTask({ title: "فحص الصفحة الرئيسية", kind: "report.generate", agent_id: "website" });
  const b = await e.orchestrator.createTask({ title: "فحص الصفحة الرئيسية", kind: "report.generate", agent_id: "website" });
  assert.equal(b.duplicate, true);
  assert.equal(a.task.id, b.task.id);
  assert.equal((await e.store.all("tasks")).length, 1);
});

test("إجراء حساس ينتظر موافقة بشرية ثم ينفّذ بعد الاعتماد فقط", async () => {
  const e = makeEngine({ reply: "مسودة خبر: بدء الدراسة" });
  const { task } = await e.orchestrator.createTask({ title: "نشر خبر بدء الدراسة", kind: "content.publish", agent_id: "content" });
  const run = await e.orchestrator.runTask(task.id);
  assert.equal(run.task.status, "awaiting_approval");
  assert.ok(run.awaiting_approval);
  assert.equal(fs.existsSync(path.join(e.dir, "outbox", `${task.id}.json`)), false);

  const decided = await e.approvals.decide({ id: run.awaiting_approval, decision: "approved", by: "أمين", note: "معتمد" });
  assert.equal(decided.executed, true);
  const after = await e.store.get("tasks", task.id);
  assert.equal(after.status, "done");
  assert.ok(fs.existsSync(path.join(e.dir, "outbox", `${task.id}.json`)));
  assert.equal(e.audit.read().some((r) => r.event === "approval.executed"), true);
});

test("الرفض البشري يمنع التنفيذ ويسجّل السبب", async () => {
  const e = makeEngine();
  const { task } = await e.orchestrator.createTask({ title: "نشر قرار", kind: "content.publish", agent_id: "content" });
  const run = await e.orchestrator.runTask(task.id);
  const decided = await e.approvals.decide({ id: run.awaiting_approval, decision: "rejected", by: "أمين", note: "مش جاهز" });
  assert.equal(decided.executed, false);
  const after = await e.store.get("tasks", task.id);
  assert.equal(after.status, "rejected");
  assert.match(after.error, /رفض بشري/);
  assert.equal(fs.existsSync(path.join(e.dir, "outbox", `${task.id}.json`)), false);
});

test("لا تنفيذ مرتين لنفس طلب الموافقة", async () => {
  const e = makeEngine();
  const { task } = await e.orchestrator.createTask({ title: "نشر إعلان", kind: "content.publish", agent_id: "content" });
  const run = await e.orchestrator.runTask(task.id);
  await e.approvals.decide({ id: run.awaiting_approval, decision: "approved", by: "أمين" });
  await assert.rejects(() => e.approvals.decide({ id: run.awaiting_approval, decision: "approved", by: "أمين" }), /محسوم/);
});

test("الإيقاف الطارئ يمنع تشغيل أي مهمة", async () => {
  const e = makeEngine();
  const { task } = await e.orchestrator.createTask({ title: "فحص", kind: "report.generate", agent_id: "website" });
  await e.settings.setEmergencyStop({ enabled: true, by: "أمين", note: "اختبار" });
  const res = await e.orchestrator.runTask(task.id);
  assert.match(res.blocked, /الإيقاف الطارئ/);
  assert.equal((await e.store.get("tasks", task.id)).status, "pending");
  await e.settings.setEmergencyStop({ enabled: false, by: "أمين" });
  const ok = await e.orchestrator.runTask(task.id);
  assert.equal(ok.task.status, "done");
});

test("إيقاف وكيل واحد يمنع مهامه فقط", async () => {
  const e = makeEngine();
  await e.settings.setAgentEnabled("website", { enabled: false, by: "أمين" });
  await assert.rejects(
    () => e.orchestrator.createTask({ title: "فحص", kind: "report.generate", agent_id: "website" }),
    /موقوف/,
  );
  const okTask = await e.orchestrator.createTask({ title: "تلخيص", kind: "analytics.summary", agent_id: "analytics" });
  const run = await e.orchestrator.runTask(okTask.task.id);
  assert.equal(run.task.status, "done");
});

test("فشل الموديل يعيد المحاولة ثم يسجل فشلًا واضحًا بعد نفاد المحاولات", async () => {
  const e = makeEngine({ provider: fakeProvider({ fail: true }) });
  const { task } = await e.orchestrator.createTask({ title: "مسودة", kind: "content.draft", agent_id: "content" });
  const r1 = await e.orchestrator.runTask(task.id);
  assert.equal(r1.task.status, "retrying");
  await e.orchestrator.runTask(task.id);
  const r3 = await e.orchestrator.runTask(task.id);
  assert.equal(r3.task.status, "failed");
  assert.ok(r3.task.error);
});

test("التخطيط بدون مفتاح يعمل بالاحتياطي المحلي ويعيّن وكلاء مناسبين", async () => {
  const e = makeEngine({ provider: { ...fakeProvider(), configured: false } });
  const plan = await e.orchestrator.plan({ request: "راجع روابط الموقع واكتب خبر عن النتيجة" });
  assert.equal(plan.source, "fallback");
  const ids = plan.steps.map((s) => s.agent_id);
  assert.ok(ids.includes("website"));
  assert.ok(ids.includes("content"));
});

test("التخطيط بالموديل يُرفض لو اقترح وكيلًا غير موجود أو نوع مهمة غير مسموح", async () => {
  const bad = fakeProvider({ reply: JSON.stringify({ steps: [{ agent_id: "hacker", kind: "data.delete", title: "x" }] }) });
  const e = makeEngine({ provider: bad });
  const plan = await e.orchestrator.plan({ request: "طلب" });
  assert.equal(plan.source, "fallback");
});

test("dispatch ينشئ مهام فعلية قابلة للتشغيل", async () => {
  const e = makeEngine();
  const out = await e.orchestrator.dispatch({ request: "افحص الموقع واكتب تقرير", requested_by: "أمين" });
  assert.ok(out.tasks.length >= 1);
  const results = await e.orchestrator.runQueue();
  assert.ok(results.length >= 1);
  assert.ok(results.every((r) => ["done", "awaiting_approval", "failed", "retrying"].includes(r.task.status)));
});
