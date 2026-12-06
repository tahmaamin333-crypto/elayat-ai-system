// منفّذ الإجراءات: كل إجراء مسموح له التنفيذ هنا فعليًا، والنشر يخرج لصندوق مراجعة (outbox) لا للموقع الحي.
import fs from "node:fs";
import path from "node:path";

export function createActions({ reportsDir = "reports", outboxDir = "outbox", fetchImpl = fetch } = {}) {
  fs.mkdirSync(reportsDir, { recursive: true });
  fs.mkdirSync(outboxDir, { recursive: true });

  return {
    async run({ action, task, agent, result }) {
      switch (action) {
        case "report.generate": {
          const file = path.join(reportsDir, `${task.id}.md`);
          const body = `# ${task.title}\n\n- الوكيل: ${agent?.name || task.agent_id}\n- المهمة: ${task.id}\n- الوقت: ${new Date().toISOString()}\n\n---\n\n${result || ""}\n`;
          fs.writeFileSync(file, body);
          return { ok: true, detail: `تقرير محفوظ في ${file}`, artifact: file };
        }
        case "site.inspect": {
          const url = task.payload?.url || "https://tahmaamin333-crypto.github.io/elayat-education/";
          const started = Date.now();
          const res = await fetchImpl(url, { method: "GET", signal: AbortSignal.timeout(20_000) });
          const text = await res.text();
          return { ok: res.ok, detail: `${url} → ${res.status} خلال ${Date.now() - started}ms، ${text.length} حرف`, data: { status: res.status, bytes: text.length } };
        }
        case "link.check": {
          const urls = task.payload?.urls || [];
          const out = [];
          for (const url of urls.slice(0, 50)) {
            try {
              const res = await fetchImpl(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(15_000) });
              out.push({ url, status: res.status, ok: res.ok });
            } catch (e) {
              out.push({ url, status: 0, ok: false, error: String(e.message).slice(0, 120) });
            }
          }
          return { ok: true, detail: `فُحص ${out.length} رابط، مكسور: ${out.filter((o) => !o.ok).length}`, data: out };
        }
        default: {
          // إجراءات النشر والتعديل: تُسلَّم لصندوق المراجعة، ولا تُنفَّذ على الموقع الحي.
          const file = path.join(outboxDir, `${task.id}.json`);
          fs.writeFileSync(file, JSON.stringify({ action, task, agent: agent?.id, result, at: new Date().toISOString() }, null, 2));
          return { ok: true, detail: `الإجراء ${action} جاهز للمراجعة في ${file} (لم يُنشر على الموقع)`, artifact: file, pending_apply: true };
        }
      }
    },
  };
}
