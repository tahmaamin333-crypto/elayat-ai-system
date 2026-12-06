// فحص روابط الموقع: يفحص صفحات الموقع الحية ويسجّل النتيجة في reports/links-<date>.json
import fs from "node:fs";
import path from "node:path";

const site = process.env.SITE_URL || "https://tahmaamin333-crypto.github.io/elayat-education/";
const paths = ["", "privacy.html", "schools.json", "news.json", "notes.json", "forms.json", "config.js", "app.js", "style.css"];
const results = [];
for (const p of paths) {
  const url = new URL(p, site).href;
  const started = Date.now();
  try {
    const res = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(20000) });
    results.push({ url, status: res.status, ok: res.ok, ms: Date.now() - started, bytes: Number(res.headers.get("content-length") || 0) });
  } catch (e) {
    results.push({ url, status: 0, ok: false, ms: Date.now() - started, error: String(e.message).slice(0, 160) });
  }
}
fs.mkdirSync("reports", { recursive: true });
const file = path.join("reports", `links-${new Date().toISOString().slice(0, 10)}.json`);
fs.writeFileSync(file, JSON.stringify({ site, at: new Date().toISOString(), results }, null, 2));
const broken = results.filter((r) => !r.ok);
console.log(JSON.stringify({ file, checked: results.length, broken: broken.length, details: broken }, null, 2));
process.exit(broken.length ? 1 : 0);
