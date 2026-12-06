// النسخ الاحتياطي والاستعادة: تصدير كل المجموعات إلى ملف JSON موقّع بالبصمة، واستعادة تجريبية حقيقية للتحقق.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { FileStore } from "../src/store.mjs";

export const COLLECTIONS = [
  "tasks", "approvals", "ai_calls", "ai_usage", "settings", "agent_state",
  "videos", "video_progress", "agents_log", "content_drafts", "tickets",
];

const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

export async function makeBackup({ store, dir = "backups", collections = COLLECTIONS } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const stamp = at.replace(/[:.]/g, "-");
  const dump = { at, format: "elayat-backup-v1", collections: {} };
  let docs = 0;
  for (const c of collections) {
    const rows = await store.all(c);
    dump.collections[c] = rows;
    docs += rows.length;
  }
  const file = path.join(dir, `backup-${stamp}.json`);
  const body = JSON.stringify(dump, null, 2);
  fs.writeFileSync(file, body);
  const checksum = sha(body);
  fs.writeFileSync(`${file}.sha256`, checksum);
  return { file, checksum, docs, at, bytes: Buffer.byteLength(body) };
}

export function listBackups(dir = "backups") {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .reverse()
    .map((f) => {
      const full = path.join(dir, f);
      const st = fs.statSync(full);
      const sumFile = `${full}.sha256`;
      const expected = fs.existsSync(sumFile) ? fs.readFileSync(sumFile, "utf8").trim() : null;
      const actual = sha(fs.readFileSync(full));
      return {
        file: full,
        name: f,
        bytes: st.size,
        at: st.mtime.toISOString(),
        checksum_ok: expected ? expected === actual : null,
      };
    });
}

// استعادة حقيقية: يفك النسخة في مخزن مؤقت مستقل، ويعيد قراءة كل مستند ويقارنه بالأصل.
export async function verifyRestore({ store, file, dir = "backups" } = {}) {
  const target = file || listBackups(dir)[0]?.file;
  if (!target) return { ok: false, error: "لا توجد نسخة احتياطية" };
  if (!fs.existsSync(target)) return { ok: false, error: `الملف غير موجود: ${target}` };

  const raw = fs.readFileSync(target);
  const expected = fs.existsSync(`${target}.sha256`) ? fs.readFileSync(`${target}.sha256`, "utf8").trim() : null;
  if (expected && sha(raw) !== expected) return { ok: false, error: "بصمة الملف لا تطابق — النسخة تالفة", file: target };

  let dump;
  try { dump = JSON.parse(raw.toString("utf8")); }
  catch (e) { return { ok: false, error: "ملف النسخة ليس JSON صالحًا: " + e.message, file: target }; }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "elayat-restore-"));
  const restored = new FileStore(tmp);
  let docs = 0;
  const problems = [];
  for (const [col, rows] of Object.entries(dump.collections || {})) {
    for (const row of rows) {
      if (!row.id) { problems.push(`${col}: مستند بدون id`); continue; }
      await restored.put(col, row);
      docs++;
    }
  }
  // مقارنة فعلية: كل مستند في النسخة يجب أن يُقرأ بنفس المحتوى بعد الاستعادة
  let compared = 0;
  for (const [col, rows] of Object.entries(dump.collections || {})) {
    for (const row of rows) {
      if (!row.id) continue;
      const back = await restored.get(col, row.id);
      if (!back) { problems.push(`${col}/${row.id}: ضاع بعد الاستعادة`); continue; }
      for (const k of Object.keys(row)) {
        if (k === "updated_at" || k === "created_at") continue;
        if (JSON.stringify(back[k]) !== JSON.stringify(row[k])) {
          problems.push(`${col}/${row.id}: حقل ${k} تغيّر بعد الاستعادة`);
          break;
        }
      }
      compared++;
    }
  }
  const liveCounts = {};
  for (const c of Object.keys(dump.collections || {})) liveCounts[c] = (await store.all(c)).length;
  fs.rmSync(tmp, { recursive: true, force: true });
  return {
    ok: problems.length === 0,
    file: target,
    at: dump.at,
    docs,
    compared,
    live_counts: liveCounts,
    problems: problems.slice(0, 20),
  };
}

if (process.argv[1] && process.argv[1].endsWith("backup.mjs")) {
  const { createStore } = await import("../src/store.mjs");
  const store = createStore({});
  const cmd = process.argv[2] || "backup";
  if (cmd === "verify") {
    const out = await verifyRestore({ store, file: process.argv[3] });
    console.log(JSON.stringify(out, null, 2));
    process.exit(out.ok ? 0 : 1);
  } else {
    const out = await makeBackup({ store });
    console.log(JSON.stringify(out, null, 2));
  }
}
