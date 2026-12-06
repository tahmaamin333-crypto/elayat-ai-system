// المهمة اليومية: يوزّع مهام الوكلاء المجدولة، ينفّذها، ويكتب تقريرًا موحّدًا.
// تُشغَّل من GitHub Actions أو يدويًا: node automation/jobs/daily.mjs
import fs from "node:fs";
import path from "node:path";
import { buildEngine } from "../../src/engine.mjs";
import { AGENTS } from "../../agents/registry.mjs";

const env = process.env;
const engine = buildEngine({ env });
const day = new Date().toISOString().slice(0, 10);
fs.mkdirSync("reports", { recursive: true });

const stop = await engine.settings.emergencyStop();
if (stop.enabled) {
  console.log(JSON.stringify({ skipped: "الإيقاف الطارئ مفعّل", since: stop.at, by: stop.by }, null, 2));
  process.exit(0);
}

const only = env.AGENT_ID || "";
const site = env.SITE_URL || "https://tahmaamin333-crypto.github.io/elayat-education/";
const created = [];

for (const agent of AGENTS) {
  if (only && agent.id !== only) continue;
  if (!agent.schedule) continue;
  if (!(await engine.settings.isAgentEnabled(agent.id))) continue;
  const payload = { site, day, url: site, urls: [site] };
  try {
    const { task, duplicate } = await engine.orchestrator.createTask({
      title: `${agent.name}: مهمة ${day}`,
      kind: agent.taskKind,
      agent_id: agent.id,
      payload,
      requested_by: "schedule",
      idempotency_key: `${agent.id}-${day}`,
    });
    created.push({ agent: agent.id, task: task.id, duplicate });
  } catch (e) {
    created.push({ agent: agent.id, error: String(e.message).slice(0, 200) });
  }
}

const results = await engine.orchestrator.runQueue({ limit: Number(env.QUEUE_LIMIT || 8) });
const status = await engine.orchestrator.status();
const ai = await engine.router.status();

const lines = [
  `# تقرير تشغيل منظومة إدارة العياط — ${day}`,
  "",
  `- المهام المنشأة اليوم: ${created.length}`,
  `- المهام المنفّذة في هذه الدورة: ${results.length}`,
  `- إجمالي المهام: ${status.tasks.total} (${Object.entries(status.tasks.byStatus).map(([k, v]) => `${k}: ${v}`).join(" · ") || "لا شيء"})`,
  `- موافقات بشرية معلّقة: ${status.approvals.pending}`,
  `- استدعاءات الذكاء اليوم: ${ai.totalCalls} · فشل: ${ai.failedToday}`,
  "",
  "## تفصيل الدورة",
  "",
];
for (const r of results) {
  const t = r.task;
  lines.push(`### ${t.title}`);
  lines.push(`- الوكيل: ${t.agent_id} · النوع: ${t.kind} · الحالة: **${t.status}**`);
  if (t.result) lines.push(`- المخرج: ${String(t.result).replace(/\n/g, " ").slice(0, 400)}`);
  if (t.execution) lines.push(`- التنفيذ: ${t.execution}`);
  if (t.error) lines.push(`- الخطأ: ${t.error}`);
  if (t.approval_id) lines.push(`- ينتظر موافقة بشرية: ${t.approval_id}`);
  lines.push("");
}
for (const c of created) if (c.error) lines.push(`- تعذّر إنشاء مهمة ${c.agent}: ${c.error}`);
const out = path.join("reports", `daily-${day}.md`);
fs.writeFileSync(out, lines.join("\n"));
console.log(JSON.stringify({ day, created: created.length, executed: results.length, report: out, ai: { calls: ai.totalCalls, failed: ai.failedToday }, pending_approvals: status.approvals.pending }, null, 2));
