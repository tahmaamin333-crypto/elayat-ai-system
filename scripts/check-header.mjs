import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";
const env = { ...process.env, PORT: "8795", ADMIN_TOKEN: "t", STORE_DIR: fs.mkdtempSync("/tmp/s-"), BACKUP_DIR: fs.mkdtempSync("/tmp/b-") };
const srv = spawn("node", ["src/server.mjs"], { cwd: process.cwd(), env, stdio: "ignore" });
await new Promise((r) => setTimeout(r, 1500));
const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
await p.goto("http://127.0.0.1:8795/videos.html", { waitUntil: "networkidle" });
const box = await p.evaluate(() => {
  const h = document.querySelector("header").getBoundingClientRect();
  const t = document.querySelector("header h1").getBoundingClientRect();
  return { header: { top: h.top, height: h.height }, title: { top: t.top, height: t.height }, scrollY: window.scrollY };
});
console.log(JSON.stringify(box));
await p.screenshot({ path: "screenshots/videos-header-check.png", clip: { x: 0, y: 0, width: 1280, height: 200 } });
await b.close(); srv.kill();
