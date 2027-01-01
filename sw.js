// Echo Chamber offline support (Sam, 2026-12-21: "Can echo chamber run
// offline somehow?"). Open the page once with internet and everything it
// needs is kept here, so it opens and flashes with no connection (in a cave).
//
// - Page files: network first (so online you always get the newest), the
//   saved copy when there's no network. A slow network gives up after 4 s.
// - Firmware: every time manifest.json loads, the newest release (and the
//   newest beta/alpha) of each device is saved, and files no release lists
//   any more are dropped. Firmware paths never change, so they're served
//   from the saved copy first.
// - Fonts and the speech-to-text library (jsDelivr) are versioned: saved the
//   first time they're used, then served from the saved copy. The speech
//   model itself is saved by the library in its own cache.
//
// Bump VERSION only when this file's caching rules change.

const VERSION = 1;
const PAGE = `ec-page-v${VERSION}`;
const FW = "ec-firmware";
const EXT = "ec-ext";

const SHELL = [
  "index.html",
  "flasher.js",
  "monitor.js",
  "audio-loop.js",
  "audio-paths.js",
  "audio-sample.txt",
  "sleep.js",
  "power.js",
  "cave.js",
  "map.js",
  "icons.js",
  "lights.js",
  "mainloop.js",
  "packets.js",
  "tests.js",
  "hwid.js",
  "boards.js",
  "updi.js",
  "phone-v1.js",
  "link-v1.js",
  "test-v1.js",
  "v1/manifest.json",
  "v1/past.json",
  "terminal.js",
  "transcript.js",
  "transcribe-worker.js",
  "vendor/esptool-js-0.5.7.js",
  "assets/icon.png",
  "assets/icon-192.png",
  "assets/icon-512.png",
  "assets/logo.png",
  "app.webmanifest",
  "manifest.json",
];

// Hosts whose files are versioned and safe to keep for good.
const EXT_HOSTS = ["cdn.jsdelivr.net", "fonts.googleapis.com", "fonts.gstatic.com"];

self.addEventListener("install", (ev) => {
  ev.waitUntil(
    (async () => {
      const c = await caches.open(PAGE);
      // One by one: a missing file mustn't stop the rest being saved.
      await Promise.all(
        SHELL.map((u) =>
          fetch(u, { cache: "no-store" })
            .then((r) => r.ok && c.put(u, r.clone()).then(() => (u === "manifest.json" ? saveFirmware(r) : 0)))
            .catch(() => {}),
        ),
      );
      self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (ev) => {
  ev.waitUntil(
    (async () => {
      for (const k of await caches.keys())
        if (k.startsWith("ec-page-") && k !== PAGE) await caches.delete(k);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (ev) => {
  const req = ev.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (url.pathname.includes("/firmware/")) ev.respondWith(firmware(req));
    else ev.respondWith(page(req, url));
  } else if (EXT_HOSTS.includes(url.hostname)) {
    ev.respondWith(external(req));
  }
});

// Same-origin page files: network first, saved copy offline. "no-cache" asks the
// site whether each file changed: GitHub Pages lets a browser keep them 10 minutes,
// which mixed a new page with old scripts after an update (Sam, 2026-12-28). What the
// page gets says the same, or a tab that stays open keeps its own copy.
async function page(req, url) {
  const c = await caches.open(PAGE);
  const key = url.pathname.endsWith("/") ? new URL("index.html", url).href : url.href.split("?")[0];
  try {
    const r = await withTimeout(fetch(req.url, { cache: "no-cache" }), 4000);
    if (r.ok) {
      c.put(key, r.clone());
      if (url.pathname.endsWith("/manifest.json")) saveFirmware(r.clone());
    }
    const headers = new Headers(r.headers);
    headers.set("cache-control", "no-cache");
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers });
  } catch (e) {
    const hit = await c.match(key);
    if (hit) return hit;
    throw e;
  }
}

async function firmware(req) {
  const c = await caches.open(FW);
  const key = req.url.split("?")[0];
  const hit = await c.match(key);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok) c.put(key, r.clone());
  return r;
}

async function external(req) {
  const c = await caches.open(EXT);
  const hit = await c.match(req.url);
  if (hit) return hit;
  const r = await fetch(req);
  if (r.ok || r.type === "opaque") c.put(req.url, r.clone());
  return r;
}

function withTimeout(p, ms) {
  return new Promise((ok, fail) => {
    const t = setTimeout(() => fail(new Error("timeout")), ms);
    p.then((v) => (clearTimeout(t), ok(v)), (e) => (clearTimeout(t), fail(e)));
  });
}

// Keep the files of each device's newest release and newest prerelease.
let saving = null;
function saveFirmware(resp) {
  saving = (saving || Promise.resolve()).then(() => saveFirmwareNow(resp)).catch(() => {});
  return saving;
}

async function saveFirmwareNow(resp) {
  const m = await resp.json();
  const base = new URL("manifest.json", self.registration.scope);
  const want = new Set();
  for (const dev of Object.values(m.devices || {})) {
    const rel = dev.releases || [];
    const pick = [rel.find((r) => !r.beta), rel.find((r) => r.beta)].filter(Boolean);
    for (const r of pick)
      for (const k of ["app", "bootloader", "partitions", "prompts"])
        if (r[k]) want.add(new URL(r[k], base).href);
  }
  const c = await caches.open(FW);
  for (const u of want) {
    if (await c.match(u)) continue;
    try {
      const r = await fetch(u, { cache: "no-store" });
      if (r.ok) await c.put(u, r);
    } catch (e) {
      // offline now: tried again next time the manifest loads
    }
  }
  for (const req of await c.keys()) if (!want.has(req.url)) await c.delete(req);
  notify();
}

async function notify() {
  const c = await caches.open(FW);
  const n = (await c.keys()).length;
  for (const cl of await self.clients.matchAll({ includeUncontrolled: true })) cl.postMessage({ type: "ec-offline", firmwareFiles: n });
}

self.addEventListener("message", (ev) => {
  if (ev.data === "ec-status") notify();
});
