// موجه الموديلات: يختار المزود حسب نوع المهمة، يفرض حدود الاستهلاك، يعيد المحاولة، ويبدّل عند الفشل.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ProviderError } from "./providers/base.mjs";
import { geminiProvider } from "./providers/gemini.mjs";

const isoDay = (d = new Date()) => d.toISOString().slice(0, 10);

export class BudgetError extends Error {
  constructor(message, detail = {}) { super(message); this.name = "BudgetError"; this.detail = detail; }
}

export function loadJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }

export class Router {
  constructor({ providers, store, rules, limits, audit, sleep, now, logger } = {}) {
    this.providers = providers; // { gemini: provider, deepseek: provider }
    this.store = store;
    this.rules = rules || loadJson(new URL("./routing/rules.json", import.meta.url).pathname);
    this.limits = limits || loadJson(new URL("./policies/limits.json", import.meta.url).pathname);
    this.audit = audit;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = now || (() => Date.now());
    this.logger = logger || console;
    this.window = new Map(); // provider -> [timestamps]
    this.breaker = new Map(); // provider -> { failures: [ts], openUntil: number }
  }

  pricing(model) {
    const p = this.limits.pricingUsdPer1M || {};
    if (p[model]) return p[model];
    const key = Object.keys(p).find((k) => k !== "default" && model.startsWith(k));
    return p[key] || p.default || { input: 0, output: 0 };
  }

  estimateCost(model, inputTokens, outputTokens) {
    const p = this.pricing(model);
    return (inputTokens / 1e6) * p.input + (outputTokens / 1e6) * p.output;
  }

  async usageToday() {
    const day = isoDay(new Date(this.now()));
    const rows = await this.store.query("ai_usage", (r) => r.id.startsWith(day));
    const byProvider = {};
    let usd = 0, calls = 0;
    for (const r of rows) {
      const provider = r.id.split("_")[1];
      byProvider[provider] = { calls: r.calls || 0, inputTokens: r.inputTokens || 0, outputTokens: r.outputTokens || 0, usd: r.usd || 0 };
      usd += r.usd || 0;
      calls += r.calls || 0;
    }
    return { day, byProvider, usd, calls };
  }

  async #bumpUsage(provider, model, usage, cost) {
    const day = isoDay(new Date(this.now()));
    const id = `${day}_${provider}`;
    const cur = (await this.store.get("ai_usage", id)) || { id, calls: 0, inputTokens: 0, outputTokens: 0, usd: 0 };
    await this.store.put("ai_usage", {
      id, provider, day, model,
      calls: cur.calls + 1,
      inputTokens: cur.inputTokens + usage.inputTokens,
      outputTokens: cur.outputTokens + usage.outputTokens,
      usd: Number((cur.usd + cost).toFixed(6)),
    });
  }

  #rateOk(provider) {
    const limit = this.limits.ratePerMinutePerProvider || 12;
    const now = this.now();
    const arr = (this.window.get(provider) || []).filter((t) => now - t < 60_000);
    this.window.set(provider, arr);
    return arr.length < limit;
  }

  #breakerOpen(provider) {
    const b = this.breaker.get(provider);
    return Boolean(b && b.openUntil > this.now());
  }

  #recordFailure(provider) {
    const cfg = this.limits.circuitBreaker || { failures: 3, windowMs: 300_000, cooldownMs: 300_000 };
    const now = this.now();
    const b = this.breaker.get(provider) || { failures: [], openUntil: 0 };
    b.failures = [...b.failures.filter((t) => now - t < cfg.windowMs), now];
    if (b.failures.length >= cfg.failures) b.openUntil = now + cfg.cooldownMs;
    this.breaker.set(provider, b);
  }

  #recordSuccess(provider) { this.breaker.set(provider, { failures: [], openUntil: 0 }); }

  async complete(kind, { system = "", prompt, maxTokens, temperature, actor = "system", validate } = {}) {
    const plan = this.rules.tasks?.[kind] || this.rules.default;
    const modelName = plan.model && this.rules.models ? this.rules.models[plan.model] || plan.model : plan.model;
    const budget = await this.usageToday();
    const enforceUsd = this.limits.enforceUsdCap !== false;
    const totalCap = this.limits.dailyUsdTotal ?? Infinity;
    const callCap = this.limits.maxCallsPerDay ?? Infinity;
    if (enforceUsd && budget.usd >= totalCap) throw new BudgetError(`تجاوزنا سقف الصرف اليومي ($${totalCap}). متوقف لحد بكره أو لحد ما الحد يترفع.`, { usd: budget.usd, cap: totalCap });
    if (budget.calls >= callCap) throw new BudgetError(`تجاوزنا عدد الطلبات اليومي (${callCap}).`, { calls: budget.calls });

    const errors = [];
    for (const name of plan.chain) {
      const provider = this.providers[name];
      if (!provider || !provider.configured) { errors.push({ provider: name, reason: "غير مضبوط (مفتاح ناقص)" }); continue; }
      if (this.#breakerOpen(name)) { errors.push({ provider: name, reason: "قاطع الدائرة مفتوح بعد أعطال متكررة" }); continue; }
      const cap = this.limits.dailyUsdPerProvider?.[name] ?? Infinity;
      if (enforceUsd && (budget.byProvider[name]?.usd || 0) >= cap) { errors.push({ provider: name, reason: `سقف المزود اليومي $${cap}` }); continue; }
      if (!this.#rateOk(name)) { errors.push({ provider: name, reason: "تجاوز معدل الطلبات في الدقيقة" }); continue; }

      const maxRetries = this.limits.maxRetriesPerProvider ?? 2;
      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const started = this.now();
        const callId = "call_" + crypto.randomUUID();
        try {
          const out = await provider.complete({ system, prompt, maxTokens: maxTokens || plan.maxTokens, temperature: temperature ?? plan.temperature, model: modelName });
          const usedModel = out.model || provider.model;
          const cost = this.estimateCost(usedModel, out.usage.inputTokens, out.usage.outputTokens);
          const latencyMs = this.now() - started;
          this.window.get(name).push(this.now());
          this.#recordSuccess(name);
          await this.#bumpUsage(name, provider.model, out.usage, cost);
          const checked = validate ? validate(out.text) : { ok: true, value: out.text };
          await this.store.put("ai_calls", {
            id: callId, kind, provider: name, model: usedModel, actor,
            inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens,
            usd: Number(cost.toFixed(6)), latencyMs, attempt, ok: checked.ok,
            error: checked.ok ? null : checked.error || "فشل التحقق من صيغة المخرج",
          });
          this.audit?.append({ event: "ai.call", kind, provider: name, model: usedModel, actor, usd: Number(cost.toFixed(6)), ok: checked.ok });
          if (!checked.ok) return { ok: false, text: out.text, error: checked.error, provider: name, model: usedModel, usage: out.usage, cost, latencyMs, callId };
          return { ok: true, text: out.text, value: checked.value, provider: name, model: usedModel, usage: out.usage, cost, latencyMs, callId };
        } catch (e) {
          const retryable = e instanceof ProviderError ? e.retryable : false;
          const latencyMs = this.now() - started;
          await this.store.put("ai_calls", {
            id: callId, kind, provider: name, model: provider.model, actor,
            inputTokens: 0, outputTokens: 0, usd: 0, latencyMs, attempt, ok: false, error: String(e.message).slice(0, 300),
          });
          this.audit?.append({ event: "ai.error", kind, provider: name, attempt, error: String(e.message).slice(0, 300) });
          errors.push({ provider: name, attempt, error: e.message });
          // كل محاولة فاشلة تُحسب على قاطع الدائرة، لا كل مهمة فاشلة.
          if (retryable) this.#recordFailure(name);
          if (retryable && attempt < maxRetries && !this.#breakerOpen(name)) {
            await this.sleep((this.limits.retryBackoffMs || 400) * 2 ** attempt);
            continue;
          }
          break;
        }
      }
    }
    const detail = errors.map((e) => `${e.provider}: ${e.reason || e.error}`).join(" | ");
    throw new Error(`فشلت كل المزودين المتاحين للمهمة ${kind} — ${detail || "لا يوجد مزود مضبوط"}`);
  }

  async status() {
    const u = await this.usageToday();
    const calls = await this.store.all("ai_calls");
    const today = isoDay(new Date(this.now()));
    const todays = calls.filter((c) => (c.created_at || "").startsWith(today));
    return {
      day: u.day,
      totalUsd: Number(u.usd.toFixed(4)),
      totalCalls: u.calls,
      byProvider: u.byProvider,
      failedToday: todays.filter((c) => !c.ok).length,
      configured: Object.fromEntries(Object.entries(this.providers).map(([k, v]) => [k, { configured: v.configured, model: v.model }])),
      caps: {
        billingMode: this.limits.billingMode || "standard",
        enforceUsdCap: this.limits.enforceUsdCap !== false,
        dailyUsdTotal: this.limits.dailyUsdTotal,
        dailyUsdPerProvider: this.limits.dailyUsdPerProvider,
        maxCallsPerDay: this.limits.maxCallsPerDay,
      },
      breakers: Object.fromEntries([...this.breaker.entries()].map(([k, v]) => [k, { open: v.openUntil > this.now() }])),
    };
  }
}

export function createRouter({ store, audit, env = process.env } = {}) {
  // Gemini فقط — DeepSeek مستبعد بقرار أمين (6 ديسمبر 2026).
  const providers = {
    gemini: geminiProvider({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || "gemini-3.5-flash" }),
  };
  return new Router({ providers, store, audit });
}
