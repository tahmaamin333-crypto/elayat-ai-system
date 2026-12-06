// إعدادات التشغيل: مفتاح الإيقاف الطارئ، وتشغيل/إيقاف كل وكيل — كلها في قاعدة البيانات مع سجل تدقيق.
export class Settings {
  constructor({ store, audit }) {
    this.store = store;
    this.audit = audit;
  }

  async emergencyStop() {
    const s = await this.store.get("settings", "emergency_stop");
    return { enabled: Boolean(s?.enabled), at: s?.at || null, by: s?.by || null, note: s?.note || "" };
  }

  async setEmergencyStop({ enabled, by, note = "" }) {
    if (typeof enabled !== "boolean") throw new Error("enabled لازم يكون true أو false");
    if (!by) throw new Error("لازم نعرف مين نفّذ الإيقاف (by)");
    const doc = { id: "emergency_stop", enabled, at: new Date().toISOString(), by, note };
    await this.store.put("settings", doc);
    this.audit?.append({ event: enabled ? "emergency_stop.enabled" : "emergency_stop.disabled", by, note });
    return doc;
  }

  async agentState(agentId) {
    const s = await this.store.get("agent_state", agentId);
    return { id: agentId, enabled: s ? s.enabled !== false : true, updated_at: s?.updated_at || null, by: s?.by || null };
  }

  async setAgentEnabled(agentId, { enabled, by }) {
    if (typeof enabled !== "boolean") throw new Error("enabled لازم يكون true أو false");
    if (!by) throw new Error("لازم نعرف مين غيّر حالة الوكيل (by)");
    const doc = { id: agentId, enabled, by };
    await this.store.put("agent_state", doc);
    this.audit?.append({ event: enabled ? "agent.enabled" : "agent.disabled", agent: agentId, by });
    return this.agentState(agentId);
  }

  async isAgentEnabled(agentId) { return (await this.agentState(agentId)).enabled; }
}
