// نسخة احتياطية يومية + اختبار استعادة حقيقي، مع الاحتفاظ بآخر 7 نسخ فقط.
import fs from "node:fs";
import path from "node:path";
import { createStore } from "../../src/store.mjs";
import { makeBackup, verifyRestore, listBackups } from "../../scripts/backup.mjs";

const store = createStore({ dir: process.env.STORE_DIR || "data" });
const dir = process.env.BACKUP_DIR || "backups";
const made = await makeBackup({ store, dir });
const verified = await verifyRestore({ store, file: made.file, dir });

// احتفاظ: آخر 7
const all = listBackups(dir).filter((b) => b.name.startsWith("backup-"));
for (const old of all.slice(7)) {
  fs.rmSync(old.file, { force: true });
  fs.rmSync(`${old.file}.sha256`, { force: true });
}
fs.mkdirSync("reports", { recursive: true });
fs.writeFileSync(path.join("reports", "backup-status.json"), JSON.stringify({ at: new Date().toISOString(), made, verified }, null, 2));
console.log(JSON.stringify({ made: made.file, docs: made.docs, verified: verified.ok, compared: verified.compared }, null, 2));
process.exit(verified.ok ? 0 : 1);
