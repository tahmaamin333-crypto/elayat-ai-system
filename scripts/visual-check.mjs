import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PROJ = "/downloads/elayat-ai-system";
const SHOTS = path.join(PROJ, "screenshots");
fs.mkdirSync(SHOTS, { recursive: true });
const TOKEN = "visual-token-abc123";
const PORT = 8791;
const STORE = fs.mkdtempSync("/tmp/elayat-vis-store-");
const BACK = fs.mkdtempSync("/tmp/elayat-vis-back-");

const env = {
  ...process.env,
  PORT: String(PORT),
  ADMIN_TOKEN: TOKEN,
  STORE_DIR: STORE,
  BACKUP_DIR: BACK,
  AUDIT_LOG: path.join(STORE, "audit.jsonl"),
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || "",
};

const server = spawn("node", ["src/server.mjs"], { cwd: PROJ, env, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const base = `http://127.0.0.1:${PORT}`;
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(base + "/api/health"); if (r.ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 250));
}

const results = { steps: [], console: [], errors: [] };
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] });

async function newCtx(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "ar-EG", ...opts });
  await ctx.addInitScript((t) => { try { localStorage.setItem("elayat_admin_token", t); } catch {} }, TOKEN);
  return ctx;
}

// ---------- 1) لوحة التحكم ----------
const ctx1 = await newCtx();
const p1 = await ctx1.newPage();
p1.on("console", (m) => { if (m.type() === "error") results.console.push("dashboard: " + m.text()); });
p1.on("pageerror", (e) => results.errors.push("dashboard pageerror: " + e.message));
await p1.goto(base + "/", { waitUntil: "networkidle" });
await p1.waitForSelector("#kpis .kpi", { timeout: 10000 });

// إسناد مهمة حقيقية من الواجهة
await p1.fill("#request", "راجع روابط الموقع واكتب تقرير بالأعطال");
await p1.click("#btn-dispatch");
await p1.waitForTimeout(2500);
results.steps.push("dispatch: " + (await p1.textContent("#dispatch-out")).trim());
await p1.screenshot({ path: path.join(SHOTS, "dashboard-desktop.png"), fullPage: true });

// موبايل
const m1 = await ctx1.newPage();
await m1.setViewportSize({ width: 390, height: 844 });
await m1.goto(base + "/", { waitUntil: "networkidle" });
await m1.waitForSelector("#kpis .kpi");
await m1.screenshot({ path: path.join(SHOTS, "dashboard-mobile.png"), fullPage: true });
const overflow = await m1.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
results.steps.push(`mobile horizontal overflow px: ${overflow}`);

// ---------- 2) مكتبة الفيديو: حفظ ثم وضع دون اتصال ----------
const ctx2 = await newCtx();
const p2 = await ctx2.newPage();
p2.on("console", (m) => { if (m.type() === "error") results.console.push("videos: " + m.text()); });
p2.on("pageerror", (e) => results.errors.push("videos pageerror: " + e.message));
await p2.goto(base + "/videos.html", { waitUntil: "networkidle" });
await p2.waitForSelector("[data-save]");
await p2.screenshot({ path: path.join(SHOTS, "videos-library.png"), fullPage: true });

const swReady = await p2.evaluate(async () => {
  if (!("serviceWorker" in navigator)) return "no-sw";
  const reg = await navigator.serviceWorker.ready;
  return reg.active ? "active" : "inactive";
});
results.steps.push("service worker: " + swReady);

await p2.click("[data-save]");
await p2.waitForSelector("[data-playoffline]", { timeout: 60000 });
results.steps.push("save: " + (await p2.textContent(".notice")).trim());
await p2.screenshot({ path: path.join(SHOTS, "videos-saved.png"), fullPage: true });

const cachedList = await p2.evaluate(async () => {
  const c = await caches.open("elayat-videos-v1");
  const keys = await c.keys();
  return keys.map((k) => k.url);
});
results.steps.push("cached video urls: " + JSON.stringify(cachedList));

// قطع الشبكة فعليًا على مستوى المتصفح ثم إعادة تحميل الصفحة
await ctx2.setOffline(true);
await p2.reload({ waitUntil: "domcontentloaded" });
await p2.waitForTimeout(1200);
const offlineBanner = await p2.isVisible("#offline-banner");
results.steps.push("offline banner visible: " + offlineBanner);
const stillRendered = await p2.isVisible("[data-playoffline]");
results.steps.push("saved list renders offline: " + stillRendered);

await p2.click("[data-playoffline]");
await p2.waitForTimeout(1500);
const playState = await p2.evaluate(async () => {
  const v = document.getElementById("vid");
  if (!v) return { error: "no video element" };
  const t0 = Date.now();
  while (Date.now() - t0 < 8000 && !(v.readyState >= 2 && v.duration > 0)) await new Promise((r) => setTimeout(r, 200));
  try { await v.play(); } catch (e) { return { error: "play() رفض: " + e.message, readyState: v.readyState }; }
  const before = v.currentTime;
  await new Promise((r) => setTimeout(r, 1200));
  return { readyState: v.readyState, duration: v.duration, advanced: v.currentTime > before, t: v.currentTime };
});
results.steps.push("offline playback: " + JSON.stringify(playState));
await p2.screenshot({ path: path.join(SHOTS, "videos-offline-playing.png"), fullPage: true });

// موضع المشاهدة محفوظ؟
const progressSaved = await p2.evaluate(() => localStorage.getItem("elayat_video_progress_v1"));
results.steps.push("progress stored: " + progressSaved);

// حذف الفيديو من الجهاز
await ctx2.setOffline(false);
await p2.reload({ waitUntil: "networkidle" });
await p2.waitForSelector("[data-delete]");
await p2.click("[data-delete]");
await p2.waitForTimeout(1200);
const afterDelete = await p2.evaluate(async () => (await (await caches.open("elayat-videos-v1")).keys()).length);
results.steps.push("cached videos after delete: " + afterDelete);
await p2.screenshot({ path: path.join(SHOTS, "videos-after-delete.png"), fullPage: true });

// ---------- 3) فيديو YouTube: لا يُدَّعى حفظه ----------
const ytRow = await p2.$('[data-id="demo-youtube-01"]');
results.steps.push("youtube row has save button: " + Boolean(await ytRow.$("[data-save]")));
await ytRow.$eval("[data-play]", (b) => b.click());
await p2.waitForTimeout(1200);
const ytText = await p2.textContent("#player-slot");
results.steps.push("youtube player text: " + ytText.replace(/\s+/g, " ").slice(0, 160));
await p2.screenshot({ path: path.join(SHOTS, "videos-youtube.png"), fullPage: true });

await browser.close();
server.kill("SIGTERM");
console.log(JSON.stringify({ results, serverLog: serverLog.slice(-500) }, null, 2));
