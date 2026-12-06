import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileStore, encodeFields, decodeFields, encodeValue, decodeValue } from "../src/store.mjs";
import { AuditLog } from "../src/audit.mjs";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "elayat-"));

test("FileStore: put/get/query/remove وتحديث updated_at", async () => {
  const s = new FileStore(tmp());
  await s.put("tasks", { id: "t1", title: "أ" });
  const got = await s.get("tasks", "t1");
  assert.equal(got.title, "أ");
  assert.ok(got.created_at && got.updated_at);
  await s.put("tasks", { id: "t1", title: "ب" });
  assert.equal((await s.get("tasks", "t1")).title, "ب");
  await s.put("tasks", { id: "t2", title: "ج" });
  assert.equal((await s.query("tasks", (r) => r.title === "ج")).length, 1);
  assert.equal((await s.all("tasks")).length, 2);
  assert.equal(await s.remove("tasks", "t2"), true);
  assert.equal(await s.remove("tasks", "nope"), false);
  assert.equal((await s.all("tasks")).length, 1);
});

test("FileStore: put بدون id يرفض", async () => {
  const s = new FileStore(tmp());
  await assert.rejects(() => s.put("x", { a: 1 }), /doc\.id/);
});

test("ترميز Firestore ذهابًا وإيابًا للنصوص والأرقام والمنطقية والمصفوفات والكائنات", () => {
  const doc = { id: "a1", title: "خبر", n: 5, ok: true, tags: ["س", "ص"], meta: { x: 1.5, y: null } };
  const back = decodeFields(encodeFields(doc));
  assert.deepEqual(back, doc);
  assert.deepEqual(decodeValue(encodeValue(3)), 3);
  assert.deepEqual(decodeValue(encodeValue(2.5)), 2.5);
});

test("سجل التدقيق: السلسلة سليمة، وأي تعديل يكسرها", () => {
  const f = path.join(tmp(), "audit.jsonl");
  const log = new AuditLog(f);
  log.append({ event: "a" });
  log.append({ event: "b" });
  assert.equal(log.verify().ok, true);
  const lines = fs.readFileSync(f, "utf8").trim().split("\n");
  const rec = JSON.parse(lines[1]);
  rec.event = "مُعدَّل";
  lines[1] = JSON.stringify(rec);
  fs.writeFileSync(f, lines.join("\n") + "\n");
  const v = new AuditLog(f).verify();
  assert.equal(v.ok, false);
});
