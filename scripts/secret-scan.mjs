// فحص أنفسنا: يمنع دفع أي مفتاح أو سر إلى المستودع.
import fs from "node:fs";
import path from "node:path";

const PATTERNS = [
  { name: "Google API key", re: /AIza[0-9A-Za-z_-]{30,}/ },
  { name: "OpenAI/DeepSeek style key", re: /sk-[0-9A-Za-z]{20,}/ },
  { name: "Private key block", re: /-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: "GitHub token", re: /gh[pousr]_[0-9A-Za-z]{30,}/ },
  { name: "Firebase service account", re: /"private_key"\s*:\s*"-----BEGIN/ },
  { name: "AWS access key", re: /AKIA[0-9A-Z]{16}/ },
];
const SKIP_DIRS = new Set([".git", "node_modules", "screenshots", "backups", ".cache"]);
const SKIP_FILES = new Set(["secret-scan.mjs", "package-lock.json"]);

const hits = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { walk(full); continue; }
    if (SKIP_FILES.has(entry.name)) continue;
    const size = fs.statSync(full).size;
    if (size > 2_000_000) continue;
    const buf = fs.readFileSync(full);
    if (buf.includes(0)) continue;
    const text = buf.toString("utf8");
    for (const p of PATTERNS) {
      const m = p.re.exec(text);
      if (m) hits.push({ file: full, pattern: p.name, sample: m[0].slice(0, 6) + "…" });
    }
  }
}
walk(process.cwd());
if (hits.length) {
  console.error("تم إيقاف الفحص: يوجد ما يشبه سرًا في الملفات التالية");
  for (const h of hits) console.error(`- ${h.file} (${h.pattern})`);
  process.exit(1);
}
console.log("لا أسرار في الملفات المفحوصة");
