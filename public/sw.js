// Service Worker: تخزين واجهة التطبيق + الفيديوهات المصرّح بحفظها، مع دعم Range Requests للمشاهدة دون إنترنت.
const VERSION = "v1";
const APP_CACHE = `elayat-app-${VERSION}`;
const VIDEO_CACHE = `elayat-videos-${VERSION}`;
const APP_FILES = ["./", "./index.html", "./videos.html", "./manifest.webmanifest", "./icon.svg", "./data/videos.json"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(
      keys.filter((k) => k.startsWith("elayat-") && k !== APP_CACHE && k !== VIDEO_CACHE).map((k) => caches.delete(k)),
    )).then(() => self.clients.claim()),
  );
});

// رسائل من الصفحة: حفظ/حذف/قائمة الفيديوهات المحفوظة
self.addEventListener("message", (event) => {
  const { type, url, id } = event.data || {};
  const port = event.ports && event.ports[0];
  const reply = (payload) => {
    const msg = { type: "sw-reply", ...payload };
    if (port) { try { port.postMessage(msg); } catch (e) {} }
    else if (event.source && event.source.postMessage) event.source.postMessage(msg);
  };
  if (type === "CACHE_VIDEO") {
    event.waitUntil(cacheVideo(url).then((r) => reply({ id, ...r })).catch((e) => reply({ id, ok: false, error: String(e.message) })));
  } else if (type === "DELETE_VIDEO") {
    event.waitUntil(caches.open(VIDEO_CACHE).then((c) => c.delete(url)).then((ok) => reply({ id, ok })));
  } else if (type === "LIST_CACHED") {
    event.waitUntil(caches.open(VIDEO_CACHE).then(async (c) => {
      const keys = await c.keys();
      reply({ ok: true, urls: keys.map((k) => k.url) });
    }));
  }
});

async function cacheVideo(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`التحميل فشل: ${res.status}`);
  const cache = await caches.open(VIDEO_CACHE);
  await cache.put(url, res.clone());
  return { ok: true, bytes: Number(res.headers.get("content-length") || 0), url };
}

// استجابة تدعم Range من الكاش (تشغيل/تقديم الفيديو دون اتصال)
async function cachedWithRange(request) {
  const cache = await caches.open(VIDEO_CACHE);
  const cached = await cache.match(request.url, { ignoreVary: true });
  if (!cached) return null;
  const range = request.headers.get("range");
  if (!range) return cached;
  const buf = await cached.arrayBuffer();
  const size = buf.byteLength;
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  let start = m && m[1] ? Number(m[1]) : 0;
  let end = m && m[2] ? Number(m[2]) : size - 1;
  if (Number.isNaN(start) || start >= size) {
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
  }
  if (end >= size) end = size - 1;
  const chunk = buf.slice(start, end + 1);
  return new Response(chunk, {
    status: 206,
    headers: {
      "content-type": cached.headers.get("content-type") || "video/mp4",
      "content-length": String(chunk.byteLength),
      "content-range": `bytes ${start}-${end}/${size}`,
      "accept-ranges": "bytes",
    },
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;

  // فيديو: الكاش أولًا (يعمل في وضع الطيران)، ثم الشبكة
  if (/\.(mp4|webm|m4a|mp3)$/i.test(url.pathname)) {
    event.respondWith((async () => {
      const hit = await cachedWithRange(req);
      if (hit) return hit;
      return fetch(req);
    })());
    return;
  }

  // واجهة التطبيق: كاش أولًا مع تحديث في الخلفية
  if (req.mode === "navigate" || APP_FILES.some((f) => url.pathname.endsWith(f.replace("./", "")))) {
    event.respondWith((async () => {
      const cache = await caches.open(APP_CACHE);
      const cached = await cache.match(req, { ignoreSearch: true });
      const network = fetch(req).then((res) => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
      return cached || (await network) || new Response("أنت غير متصل ولا نسخة محفوظة من هذه الصفحة", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    })());
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(APP_CACHE);
    const cached = await cache.match(req, { ignoreSearch: true });
    if (cached) return cached;
    try { return await fetch(req); } catch { return new Response("", { status: 504 }); }
  })());
});
