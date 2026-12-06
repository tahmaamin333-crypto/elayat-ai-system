// سجل عمليات غير قابل للتعديل الخفي: JSONL بسلسلة hash متصلة.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export class AuditLog {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
  }
  #lastHash() {
    try {
      const txt = fs.readFileSync(this.file, "utf8").trim();
      if (!txt) return "GENESIS";
      const lines = txt.split("\n");
      return JSON.parse(lines[lines.length - 1]).hash;
    } catch { return "GENESIS"; }
  }
  append(event) {
    const prev = this.#lastHash();
    const rec = { ts: new Date().toISOString(), ...event, prev };
    rec.hash = crypto.createHash("sha256").update(JSON.stringify(rec)).digest("hex");
    fs.appendFileSync(this.file, JSON.stringify(rec) + "\n");
    return rec;
  }
  read(limit = 200) {
    try {
      const lines = fs.readFileSync(this.file, "utf8").trim().split("\n").filter(Boolean);
      return lines.slice(-limit).map((l) => JSON.parse(l));
    } catch { return []; }
  }
  verify() {
    const rows = this.read(1_000_000);
    let prev = "GENESIS";
    for (const r of rows) {
      const { hash, ...rest } = r;
      const expect = crypto.createHash("sha256").update(JSON.stringify({ ...rest, prev })).digest("hex");
      if (rest.prev !== prev || expect !== hash) return { ok: false, at: r.ts, broken_hash: hash };
      prev = hash;
    }
    return { ok: true, entries: rows.length };
  }
}
