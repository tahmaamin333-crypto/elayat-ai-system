// تركيب المنظومة كاملة من مكوناتها — نقطة واحدة تستخدمها السيرفر والاختبارات والمهام المجدولة.
import { createStore } from "./store.mjs";
import { AuditLog } from "./audit.mjs";
import { Router, createRouter } from "../ai/router.mjs";
import { createActions } from "./actions.mjs";
import { Approvals } from "./approvals.mjs";
import { createRunner } from "./runner.mjs";
import { Orchestrator } from "./orchestrator.mjs";
import { Settings } from "./settings.mjs";

export function buildEngine({ store, router, env = process.env, dirs } = {}) {
  const st = store || createStore({ dir: env.STORE_DIR });
  const audit = new AuditLog(env.AUDIT_LOG || "data/audit.jsonl");
  const rt = router || createRouter({ store: st, audit, env });
  const actions = createActions({ reportsDir: dirs?.reports || "reports", outboxDir: dirs?.outbox || "outbox" });
  const approvals = new Approvals({ store: st, audit, actions });
  const runner = createRunner({ router: rt, audit });
  const settings = new Settings({ store: st, audit });
  const orchestrator = new Orchestrator({ store: st, audit, router: rt, actions, approvals, runner, settings });
  return { store: st, audit, router: rt, actions, approvals, runner, settings, orchestrator };
}
