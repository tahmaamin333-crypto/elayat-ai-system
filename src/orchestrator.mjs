// المنسق: يستقبل الطلب، يقسمه خطوات، يعيّن وكيلًا لكل خطوة، يمنع التكرار، ويحفظ سجل التسليم والاستلام.
import crypto from "node:crypto";
import { AGENTS, getAgent } from "../agents/registry.mjs";
import { requiresApproval, agentCan, MAX_ATTEMPTS } from "./policies.mjs";

const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();

// خريطة احتياطية عندما يكون الموديل غير متاح: كلمات مفتاحية → وكيل.
const KEYWORD_AGENTS = [
  { re: /(خبر|إعلان|مقال|محتوى|نص)/, agent: "content" },
  { re: /(رابط|صفحة|موقع|نموذج معطل|404)/, agent: "website" },
  { re: /(طالب|نتيجة|قبول|غياب)/, agent: "students" },
  { re: /(معلم|عامل|إجازة|نقل)/, agent: "teachers" },
  { re: /(مدرسة|دليل|مدير مدرسة)/, agent: "schools" },
  { re: /(مذكرة|ملخص|ملف|مادة)/, agent: "learning-resources" },
  { re: /(فيديو|يوتيوب|درس مرئي)/, agent: "video-library" },
  { re: /(شكوى|استفسار|سؤال|دعم)/, agent: "support" },
  { re: /(seo|بحث|فهرسة|وصول)/i, agent: "seo" },
  { re: /(أمن|ثغرة|صلاحيات|اختراق)/, agent: "security" },
  { re: /(اختبار|جودة|فحص)/, agent: "qa" },
  { re: /(إحصائ|تحليل|زيارات|أداء)/, agent: "analytics" },
];

export class Orchestrator {
  constructor({ store, audit, router, actions, approvals, runner, settings, now } = {}) {
    this.store = store;
    this.audit = audit;
    this.router = router;
    this.actions = actions;
    this.approvals = approvals;
    this.runner = runner;
    this.settings = settings;
    this.now = now || (() => new Date());
  }

  async createTask({ title, kind, agent_id, payload = {}, note = "", requested_by = "system", idempotency_key }) {
    if (!title) throw new Error("عنوان المهمة مطلوب");
    const key = idempotency_key || crypto.createHash("sha256").update(`${agent_id}|${kind}|${norm(title)}`).digest("hex").slice(0, 16);
    const existing = await this.store.query("tasks", (t) => t.idempotency_key === key && ["pending", "running", "awaiting_approval"].includes(t.status));
    if (existing.length) return { task: existing[0], duplicate: true };
    const agent = getAgent(agent_id);
    if (!agent) throw new Error(`وكيل غير معروف: ${agent_id}`);
    if (this.settings && !(await this.settings.isAgentEnabled(agent_id))) throw new Error(`الوكيل ${agent_id} موقوف حاليًا`);
    if (!agentCan(agent, kind)) throw new Error(`الوكيل ${agent_id} غير مخوّل لنوع المهمة ${kind}`);
    const task = {
      id: "task_" + crypto.randomUUID(),
      title, kind, agent_id, payload, note, requested_by,
      idempotency_key: key,
      status: "pending", attempts: 0, result: null, error: null,
      created_at: this.now().toISOString(),
    };
    await this.store.put("tasks", task);
    this.audit?.append({ event: "task.created", task: task.id, agent: agent_id, kind });
    return { task, duplicate: false };
  }

  async plan({ request, requested_by = "system" }) {
    // 1) محاولة تخطيط بالموديل، مع تحقق صارم من الصيغة.
    try {
      const out = await this.router.complete("orchestrator.plan", {
        system: [
          "أنت منسق وكلاء في منظومة إدارة تعليمية. قسّم الطلب إلى خطوات صغيرة.",
          `الوكلاء المتاحون: ${AGENTS.map((a) => `${a.id} (${a.section}; أنواع المهام: ${a.taskKind})`).join(", ")}.`,
          'أعد JSON فقط بالشكل: {"steps":[{"agent_id":"...","kind":"...","title":"..."}]} بحد أقصى 4 خطوات.',
          "استخدم فقط أنواع المهام المذكورة لكل وكيل. لا تخترع وكيلًا.",
        ].join("\n"),
        prompt: `الطلب: ${request}`,
        actor: "orchestrator",
        validate: (text) => {
          try {
            const cleaned = text.replace(/```json|```/g, "").trim();
            const start = cleaned.indexOf("{");
            const parsed = JSON.parse(cleaned.slice(start, cleaned.lastIndexOf("}") + 1));
            if (!Array.isArray(parsed.steps) || !parsed.steps.length) return { ok: false, error: "لا خطوات" };
            const steps = parsed.steps.slice(0, 4).map((s) => ({
              agent_id: String(s.agent_id || ""),
              kind: String(s.kind || ""),
              title: String(s.title || request).slice(0, 200),
            }));
            const bad = steps.find((s) => !getAgent(s.agent_id) || !agentCan(getAgent(s.agent_id), s.kind));
            if (bad) return { ok: false, error: `خطوة غير مسموحة: ${bad.agent_id}/${bad.kind}` };
            return { ok: true, value: { steps, source: "model" } };
          } catch (e) { return { ok: false, error: "JSON غير صالح: " + e.message }; }
        },
      });
      if (out.ok) return out.value;
    } catch (e) {
      this.audit?.append({ event: "plan.model_failed", error: String(e.message).slice(0, 200) });
    }
    // 2) احتياطي محلي بالكلمات المفتاحية (يعمل بدون أي مفتاح).
    const hits = KEYWORD_AGENTS.filter((k) => k.re.test(request)).map((k) => k.agent);
    const agents = hits.length ? [...new Set(hits)].slice(0, 3) : ["website"];
    return {
      source: "fallback",
      steps: agents.map((id) => {
        const a = getAgent(id);
        return { agent_id: id, kind: a.taskKind, title: request.slice(0, 200) };
      }),
    };
  }

  async dispatch({ request, requested_by = "system" }) {
    const plan = await this.plan({ request, requested_by });
    const created = [];
    for (const step of plan.steps) {
      const { task, duplicate } = await this.createTask({ ...step, payload: { request }, requested_by });
      created.push({ task_id: task.id, agent_id: step.agent_id, kind: step.kind, duplicate });
    }
    this.audit?.append({ event: "dispatch", requested_by, steps: created.length, source: plan.source });
    return { plan, tasks: created };
  }

  async runTask(taskId) {
    if (this.settings) {
      const stop = await this.settings.emergencyStop();
      if (stop.enabled) {
        const task = await this.store.get("tasks", taskId);
        this.audit?.append({ event: "task.blocked.emergency_stop", task: taskId });
        return { task, blocked: "الإيقاف الطارئ مفعّل — كل الأتمتة متوقفة" };
      }
      const t0 = await this.store.get("tasks", taskId);
      if (t0 && !(await this.settings.isAgentEnabled(t0.agent_id))) return { task: t0, blocked: `الوكيل ${t0.agent_id} موقوف` };
    }
    const task = await this.store.get("tasks", taskId);
    if (!task) throw new Error("المهمة غير موجودة");
    if (!["pending", "failed", "retrying"].includes(task.status)) return { task, skipped: `الحالة ${task.status}` };
    const agent = getAgent(task.agent_id);
    await this.store.put("tasks", { ...task, status: "running", attempts: (task.attempts || 0) + 1, started_at: this.now().toISOString() });
    try {
      const out = await this.runner({ agent, task });
      const action = task.kind;
      if (requiresApproval(action)) {
        const appr = await this.approvals.request({
          taskId: task.id, action, title: task.title,
          detail: (out.text || "").slice(0, 2000), requestedBy: agent.id,
        });
        const updated = { ...task, status: "awaiting_approval", result: out.text, provider: out.provider, model: out.model, approval_id: appr.id, attempts: task.attempts + 1 };
        await this.store.put("tasks", updated);
        this.audit?.append({ event: "task.awaiting_approval", task: task.id, approval: appr.id, action });
        return { task: updated, awaiting_approval: appr.id };
      }
      const exec = await this.actions.run({ action, task, agent, result: out.text });
      const updated = {
        ...task, status: exec.ok ? "done" : "failed", result: out.text, provider: out.provider, model: out.model,
        execution: exec.detail, artifact: exec.artifact || null, attempts: task.attempts + 1,
        finished_at: this.now().toISOString(), error: exec.ok ? null : exec.detail,
      };
      await this.store.put("tasks", updated);
      this.audit?.append({ event: "task.finished", task: task.id, status: updated.status, agent: agent.id });
      return { task: updated };
    } catch (e) {
      const attempts = (task.attempts || 0) + 1;
      const updated = {
        ...task, status: attempts >= MAX_ATTEMPTS ? "failed" : "retrying",
        error: String(e.message).slice(0, 500), attempts, last_error_at: this.now().toISOString(),
      };
      await this.store.put("tasks", updated);
      this.audit?.append({ event: "task.error", task: task.id, attempts, error: updated.error });
      return { task: updated };
    }
  }

  async runQueue({ limit = 5 } = {}) {
    const rows = await this.store.all("tasks");
    const runnable = rows.filter((t) => ["pending", "retrying"].includes(t.status)).sort((a, b) => (a.created_at || "").localeCompare(b.created_at || "")).slice(0, limit);
    const results = [];
    for (const t of runnable) results.push(await this.runTask(t.id));
    return results;
  }

  async status() {
    const tasks = await this.store.all("tasks");
    const approvals = await this.store.all("approvals");
    const byStatus = {};
    for (const t of tasks) byStatus[t.status] = (byStatus[t.status] || 0) + 1;
    return {
      tasks: { total: tasks.length, byStatus },
      approvals: { pending: approvals.filter((a) => a.status === "pending").length, total: approvals.length },
      agents: AGENTS.map((a) => ({
        id: a.id, name: a.name, section: a.section, enabled: a.enabled !== false,
        open: tasks.filter((t) => t.agent_id === a.id && ["pending", "running", "retrying", "awaiting_approval"].includes(t.status)).length,
        done: tasks.filter((t) => t.agent_id === a.id && t.status === "done").length,
        failed: tasks.filter((t) => t.agent_id === a.id && t.status === "failed").length,
      })),
    };
  }
}
