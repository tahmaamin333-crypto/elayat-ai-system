// دالة Vercel: تمرر كل مسارات /api/* إلى سيرفر اللوحة نفسه بدون أي تغيير في المنطق.
// نظام ملفات Vercel للقراءة فقط، فالمخزن والسجل والنسخ الاحتياطية كلها على /tmp (مؤقت بين التشغيلات).
import fs from "node:fs";
import { createServer } from "../src/server.mjs";

const BASE = process.env.ELAYAT_WORK_DIR || "/tmp/elayat";
for (const d of ["data", "reports", "outbox", "backups"]) {
  try { fs.mkdirSync(`${BASE}/${d}`, { recursive: true }); } catch { /* موجود */ }
}
try { process.chdir(BASE); } catch { /* مش قادر — هنكمل بالمسارات المطلقة */ }

process.env.STORE_DIR = process.env.STORE_DIR || `${BASE}/data`;
process.env.AUDIT_LOG = process.env.AUDIT_LOG || `${BASE}/data/audit.jsonl`;
process.env.BACKUP_DIR = process.env.BACKUP_DIR || `${BASE}/backups`;

const server = createServer({});
server.on("clientError", (_err, socket) => { try { socket.destroy(); } catch { /* تجاهل */ } });

export default function handler(req, res) {
  return server.emit("request", req, res);
}
