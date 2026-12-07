// دالة Vercel: تمرر كل مسارات /api/* إلى سيرفر اللوحة نفسه بدون أي تغيير في المنطق.
// نظام ملفات Vercel للقراءة فقط، فالمخزن والنسخ الاحتياطية على /tmp (مؤقت بين التشغيلات).
import { createServer } from "../src/server.mjs";

process.env.STORE_DIR = process.env.STORE_DIR || "/tmp/elayat-data";
process.env.BACKUP_DIR = process.env.BACKUP_DIR || "/tmp/elayat-backups";

const server = createServer({});
server.on("clientError", (_err, socket) => { try { socket.destroy(); } catch {} });

export default function handler(req, res) {
  return server.emit("request", req, res);
}
