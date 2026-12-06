// بوابة الموافقة البشرية: الإجراءات الحساسة لا تُنفَّذ إلا بقرار مسجّل باسم من اعتمد.
import crypto from "node:crypto";

export class Approvals {
  constructor({ store, audit, actions }) {
    this.store = store;
    this.audit = audit;
    this.actions = actions;
  }

  async request({ taskId, action, title, detail, requestedBy }) {
    const id = "appr_" + crypto.randomUUID();
    const doc = { id, task_id: taskId, action, title, detail: detail || "", requested_by: requestedBy, status: "pending", decision_by: null, decision_note: null };
    await this.store.put("approvals", doc);
    this.audit?.append({ event: "approval.requested", approval: id, task: taskId, action });
    return doc;
  }

  async list({ status } = {}) {
    const rows = await this.store.all("approvals");
    const filtered = status ? rows.filter((r) => r.status === status) : rows;
    return filtered.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
  }

  async decide({ id, decision, by, note }) {
    if (!["approved", "rejected"].includes(decision)) throw new Error("القرار لازم يكون approved أو rejected");
    if (!by) throw new Error("لازم نعرف مين اعتمد (by)");
    const appr = await this.store.get("approvals", id);
    if (!appr) throw new Error("طلب الموافقة غير موجود");
    if (appr.status !== "pending") throw new Error(`الطلب محسوم بالفعل: ${appr.status}`);
    const task = await this.store.get("tasks", appr.task_id);
    const updated = { ...appr, status: decision, decision_by: by, decision_note: note || "", decided_at: new Date().toISOString() };
    await this.store.put("approvals", updated);
    this.audit?.append({ event: "approval.decided", approval: id, task: appr.task_id, decision, by });

    if (decision === "rejected") {
      if (task) await this.store.put("tasks", { ...task, status: "rejected", error: `رفض بشري: ${note || ""}` });
      return { approval: updated, executed: false };
    }
    // معتمد: ينفّذ الإجراء (والنشر يخرج لصندوق المراجعة، لا للموقع الحي)
    const agent = { id: task?.agent_id, name: task?.agent_id };
    const exec = await this.actions.run({ action: appr.action, task: task || { id: appr.task_id, payload: {} }, agent, result: task?.result });
    if (task) await this.store.put("tasks", { ...task, status: exec.ok ? "done" : "failed", executed_at: new Date().toISOString(), execution: exec.detail });
    this.audit?.append({ event: "approval.executed", approval: id, task: appr.task_id, action: appr.action, ok: exec.ok });
    return { approval: updated, executed: exec.ok, detail: exec.detail };
  }
}
