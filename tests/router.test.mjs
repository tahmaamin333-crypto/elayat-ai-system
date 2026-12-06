import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Router, BudgetError } from "../ai/router.mjs";
import { FileStore } from "../src/store.mjs";
import { fakeProvider } from "./helpers.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "elayat-r-"));
const rules = JSON.parse(fs.readFileSync(new URL("../ai/routing/rules.json", import.meta.url), "utf8"));
const limits = JSON.parse(fs.readFileSync(new URL("../ai/policies/limits.json", import.meta.url), "utf8"));

function makeRouter({ provider, lim = limits } = {}) {
  const store = new FileStore(tmp());
  const p = provider || fakeProvider();
  const r = new Router({ providers: { gemini: p }, store, rules, limits: lim, sleep: async () => {} });
  return { r, store, p };
}

test("يختار موديل المهمة الصحيح ويسجل الاستخدام والتكلفة", async () => {
  const { r, store, p } = makeRouter();
  const out = await r.complete("analytics.summary", { prompt: "لخص" });
  assert.equal(out.ok, true);
  assert.equal(p.calls[0].model, rules.models[rules.tasks["analytics.summary"].model]);
  const usage = await r.usageToday();
  assert.equal(usage.calls, 1);
  assert.ok(usage.usd > 0);
  assert.equal((await store.all("ai_calls")).length, 1);
});

test("مزود غير مضبوط يعطي خطأ واضحًا لا نجاحًا وهميًا", async () => {
  const { r } = makeRouter({ provider: { ...fakeProvider(), configured: false } });
  await assert.rejects(() => r.complete("support.answer", { prompt: "س" }), /فشلت كل المزودين/);
});

test("إعادة المحاولة على خطأ عابر ثم النجاح", async () => {
  const p = fakeProvider({ failTimes: 1 });
  const { r } = makeRouter({ provider: p });
  const out = await r.complete("content.draft", { prompt: "اكتب" });
  assert.equal(out.ok, true);
  assert.equal(p.calls.length, 2);
});

test("قاطع الدائرة يفتح بعد أعطال متكررة ويمنع الاستدعاء", async () => {
  const p = fakeProvider({ fail: true });
  const { r } = makeRouter({ provider: p });
  await assert.rejects(() => r.complete("content.draft", { prompt: "1" }));
  await assert.rejects(() => r.complete("content.draft", { prompt: "2" }));
  const callsBefore = p.calls.length;
  await assert.rejects(() => r.complete("content.draft", { prompt: "3" }), /قاطع الدائرة/);
  assert.equal(p.calls.length, callsBefore);
});

test("سقف الصرف اليومي يوقف الاستدعاء قبل الشبكة", async () => {
  const lim = { ...limits, enforceUsdCap: true, dailyUsdTotal: 0.0000001 };
  const { r, p } = makeRouter({ lim });
  await r.complete("content.draft", { prompt: "أ" });
  await assert.rejects(() => r.complete("content.draft", { prompt: "ب" }), BudgetError);
  assert.equal(p.calls.length, 1);
});

test("سقف عدد الطلبات اليومي يُحترم", async () => {
  const lim = { ...limits, maxCallsPerDay: 1, enforceUsdCap: false };
  const { r } = makeRouter({ lim });
  await r.complete("content.draft", { prompt: "أ" });
  await assert.rejects(() => r.complete("content.draft", { prompt: "ب" }), /عدد الطلبات/);
});

test("التحقق البرمجي من صيغة المخرج يرفض مخرجات غير صالحة", async () => {
  const p = fakeProvider({ reply: "مش JSON خالص" });
  const { r } = makeRouter({ provider: p });
  const out = await r.complete("orchestrator.plan", {
    prompt: "خطة",
    validate: (t) => (t.includes("steps") ? { ok: true, value: t } : { ok: false, error: "لا خطوات" }),
  });
  assert.equal(out.ok, false);
  assert.match(out.error, /لا خطوات/);
});
