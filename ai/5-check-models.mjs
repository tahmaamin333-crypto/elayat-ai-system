// التحقق الحقيقي من مفتاح Gemini: يعرض الموديلات المتاحة، ويتأكد من أسماء الموديلات في rules.json،
// ثم يعمل نداء توليد صغير فعلي على كل موديل مستخدم في التوجيه (lite/flash/pro).
// التشغيل: GEMINI_API_KEY=... node ai/check-models.mjs   — لا يطبع المفتاح أبدًا.
import fs from "node:fs";
import { geminiProvider } from "./providers/gemini.mjs";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("GEMINI_API_KEY غير موجود في البيئة");
  process.exit(2);
}
const rules = JSON.parse(fs.readFileSync(new URL("./routing/rules.json", import.meta.url), "utf8"));
const p = geminiProvider({ apiKey });
const models = await p.listModels();
const listed = new Set(models);
const used = [...new Set(Object.values(rules.models || {}))];

const availability = used.map((m) => ({ model: m, listed: listed.has(m) }));
console.log(JSON.stringify({ listed_total: models.length, used_in_rules: availability }, null, 2));

const live = [];
for (const m of used) {
  try {
    const out = await p.complete({
      prompt: "اكتب كلمة واحدة فقط: جاهز",
      maxTokens: 300,
      temperature: 0,
      model: m,
    });
    live.push({ model: m, ok: true, text: (out.text || "").trim().slice(0, 40), usage: out.usage });
  } catch (e) {
    live.push({ model: m, ok: false, error: String(e.message).slice(0, 240) });
  }
}
console.log(JSON.stringify({ live_calls: live }, null, 2));

const failed = live.filter((r) => !r.ok);
if (failed.length) {
  console.error(`فشل ${failed.length} موديل من ${live.length} في النداء الحقيقي`);
  process.exit(1);
}
