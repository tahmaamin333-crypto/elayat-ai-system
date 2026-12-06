import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";
const env = { ...process.env, PORT: "8793", ADMIN_TOKEN: "t", STORE_DIR: fs.mkdtempSync("/tmp/s-"), BACKUP_DIR: fs.mkdtempSync("/tmp/b-") };
const srv = spawn("node", ["src/server.mjs"], { cwd: process.cwd(), env, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await b.newPage();
p.on("console", (m) => console.log("CONSOLE", m.type(), m.text()));
p.on("pageerror", (e) => console.log("PAGEERROR", e.message));
await p.goto("http://127.0.0.1:8793/videos.html", { waitUntil: "load" });
await p.waitForTimeout(2500);
const out = await p.evaluate(async () => {
  const log = [];
  try {
    const r = await fetch("data/videos.json", { cache: "no-store" });
    log.push("fetch json status " + r.status);
    const j = await r.json();
    log.push("items " + (j.items || []).length);
  } catch (e) { log.push("fetch json ERR " + e.message); }
  const reg = await navigator.serviceWorker.ready;
  const w = reg.active;
  log.push("worker state " + w?.state);
  const reply = await new Promise((resolve) => {
    const id = "x1";
    const onMsg = (ev) => { if (ev.data?.type === "sw-reply" && ev.data.id === id) { navigator.serviceWorker.removeEventListener("message", onMsg); resolve(ev.data); } };
    navigator.serviceWorker.addEventListener("message", onMsg);
    w.postMessage({ type: "LIST_CACHED", id });
    setTimeout(() => resolve({ timeout: true }), 5000);
  });
  log.push("reply " + JSON.stringify(reply));
  const keys = await caches.keys();
  log.push("caches " + JSON.stringify(keys));
  return log;
});
console.log(out.join("\n"));
await b.close(); srv.kill();
