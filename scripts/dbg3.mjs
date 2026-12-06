import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";
const env = { ...process.env, PORT: "8794", ADMIN_TOKEN: "t", STORE_DIR: fs.mkdtempSync("/tmp/s-"), BACKUP_DIR: fs.mkdtempSync("/tmp/b-") };
const srv = spawn("node", ["src/server.mjs"], { cwd: process.cwd(), env, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await b.newPage();
p.on("console", (m) => console.log("CONSOLE", m.type(), m.text()));
p.on("pageerror", (e) => console.log("PAGEERROR", e.message));
await p.goto("http://127.0.0.1:8794/videos.html", { waitUntil: "load" });
await p.waitForTimeout(2000);
const out = await p.evaluate(async () => {
  const log = [];
  log.push("typeof init " + typeof window.init);
  try { await window.init(); log.push("init ok"); } catch (e) { log.push("init ERR " + e.message); }
  log.push("list len " + (document.getElementById("list").textContent || "").slice(0, 60));
  try {
    const r = await askSW({ type: "LIST_CACHED" });
    log.push("askSW " + JSON.stringify(r));
  } catch (e) { log.push("askSW ERR " + e.message); }
  return log;
});
console.log(out.join("\n"));
await b.close(); srv.kill();
