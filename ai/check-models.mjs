// التحقق من مفتاح Gemini ومن أسماء الموديلات المتاحة فعليًا (بدون اختبار توليد مكلف).
import { geminiProvider } from "./providers/gemini.mjs";

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) {
  console.error("GEMINI_API_KEY غير موجود في البيئة");
  process.exit(2);
}
const p = geminiProvider({ apiKey });
const models = await p.listModels();
const wanted = ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-pro"];
const report = wanted.map((m) => ({ model: m, available: models.includes(m) }));
console.log(JSON.stringify({ total: models.length, report, sample: models.filter((m) => m.includes("2.5")).slice(0, 12) }, null, 2));

// نداء حقيقي صغير للتأكد أن المفتاح يعمل فعلًا
const out = await p.complete({ prompt: "اكتب كلمة واحدة فقط: جاهز", maxTokens: 16, temperature: 0, model: "gemini-2.5-flash-lite" });
console.log(JSON.stringify({ live_call: { text: out.text.slice(0, 60), usage: out.usage, model: out.model } }, null, 2));
