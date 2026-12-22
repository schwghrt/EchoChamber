// Transcript tab (Sam, 2026-12-21): speech to text of what the Bridge on
// the cable hears and sends. The unit streams it with `vox on` as
// "VOX <base64 Echo Bus frame>" lines (MSG_VOICE, packets.js); each talk
// spell arrives as one segment (start flag ... end flag) with 0.5 s from
// before it started. A finished segment goes to Whisper in a worker
// (transcribe-worker.js) and comes back as one line of text, labelled with
// the sources that were active (cave line, Bridge mic, radio, cell call).
import { parseFrame, decodeVoice, fromBase64, MSG } from "./packets.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const SRC_NAME = ["Cave line", "Bridge mic", "Radio", "Cell call"];
const SRC_WORD = ["cave", "mic", "radio", "cell"];
const KEEP_MS = 4000; // `vox on` again this often (the unit stops after 10 s without)
const MAX_SEG_S = 25; // Whisper's window is 30 s: longer talk is cut here
// Whisper writes these for noise or silence; they're not speech.
const JUNK = /^[\s.]*$|^\[.*\]$|^\(.*\)$|^(thank you|thanks for watching|you)[.!]*$/i;

let api = null, worker = null, modelLoaded = "", ready = false, listening = false, keepTimer = null;
let seg = null, segN = 0;
const lines = []; // { at, src, text, pcm, state }
const queue = [];
let busy = false, audioCtx = null;

function msg(text, kind = "") {
  const el = $("v-msg");
  el.textContent = text;
  el.className = "msg" + (kind ? " " + kind : "");
}

// ------------------------------------------------------------ the model
function ensureWorker() {
  const model = $("v-model").value;
  if (worker && modelLoaded === model) return;
  worker?.terminate();
  ready = false;
  modelLoaded = model;
  worker = new Worker(new URL("./transcribe-worker.js", import.meta.url), { type: "module" });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === "progress") {
      const pct = m.total ? Math.round((m.loaded / m.total) * 100) : 0;
      $("v-status").textContent = `Downloading the speech model (first time only): ${(m.loaded / 1e6).toFixed(0)} of ${(m.total / 1e6).toFixed(0)} MB, ${pct} %`;
    } else if (m.type === "ready") {
      ready = true;
      $("v-status").textContent = `Speech model ready, running on the ${m.device === "webgpu" ? "graphics card" : "processor (slower; Chrome with a graphics card is faster)"}.`;
      pump();
    } else if (m.type === "text") {
      const l = lines.find((x) => x.id === m.id);
      if (l) {
        l.text = JUNK.test(m.text) ? "" : m.text;
        l.state = l.text ? "done" : "empty";
        draw();
      }
      busy = false;
      pump();
    } else if (m.type === "error") {
      const l = lines.find((x) => x.id === m.id);
      if (l) (l.state = "error"), (l.text = m.error);
      else $("v-status").textContent = "The speech model couldn't load: " + m.error;
      busy = false;
      draw();
      pump();
    }
  };
  $("v-status").textContent = "Loading the speech model…";
  worker.postMessage({ type: "load", model });
}

// 8 kHz -> 16 kHz for Whisper (linear; the audio is phone-band anyway).
function up2(x) {
  const y = new Float32Array(x.length * 2);
  for (let i = 0; i < x.length; i++) {
    const a = x[i], b = i + 1 < x.length ? x[i + 1] : a;
    y[2 * i] = a;
    y[2 * i + 1] = (a + b) / 2;
  }
  return y;
}

function pump() {
  if (busy || !ready) return;
  const l = queue.shift();
  if (!l) return;
  busy = true;
  l.state = "working";
  draw();
  worker.postMessage({ type: "run", id: l.id, audio: up2(l.pcm) });
}

// ------------------------------------------------------------ the stream
function finishSegment() {
  if (!seg) return;
  const n = seg.parts.reduce((a, p) => a + p.length, 0);
  if (n >= 4000) { // at least 0.5 s
    const pcm = new Float32Array(n);
    let o = 0;
    for (const p of seg.parts) pcm.set(p, o), (o += p.length);
    // Label by the sources active in most of it.
    const top = seg.counts.map((c, i) => [c, i]).filter(([c]) => c >= Math.max(2, seg.frames * 0.2)).map(([, i]) => SRC_NAME[i]);
    const l = { id: ++segN, at: seg.at, src: top.join(" + ") || "Unknown", text: "", pcm, state: "queued", gap: seg.gap };
    lines.push(l);
    queue.push(l);
    draw();
    pump();
  }
  seg = null;
}

export function transcriptOnLine(line) {
  const m = line.match(/^VOX ([A-Za-z0-9+/=]{16,})\s*$/);
  if (!m) {
    if (/^VOX (on|off)/.test(line)) $("v-unit").textContent = line.replace(/^VOX /, "Unit: ");
    return;
  }
  if (!listening) return;
  const f = parseFrame(fromBase64(m[1]));
  if (!f.ok || f.msg !== MSG.VOICE) return;
  const v = decodeVoice(f.payload);
  if (!v) return;
  if (v.start || !seg) {
    finishSegment();
    seg = { at: new Date(Date.now() - 500), parts: [], counts: [0, 0, 0, 0], frames: 0, gap: false };
  }
  seg.parts.push(v.pcm);
  seg.frames++;
  if (v.gap) seg.gap = true;
  for (let i = 0; i < 4; i++) if (v.sources & (1 << i)) seg.counts[i]++;
  const len = seg.parts.length * v.pcm.length;
  $("v-live").textContent = `Hearing ${SRC_NAME.filter((_, i) => v.sources & (1 << i)).join(" + ") || "…"} (${(len / 8000).toFixed(1)} s)`;
  if (v.end || len >= MAX_SEG_S * 8000) {
    finishSegment();
    $("v-live").textContent = "";
  }
}

function sources() {
  return SRC_WORD.filter((_, i) => $("v-src" + i).checked).join(" ") || "all";
}

async function start() {
  const cur = api.current();
  if (!cur) return msg("Connect an Echo Bridge first (Connect, at the top).", "note");
  if (cur.info.device !== "EchoBridgeV2") return msg("Transcripts need an Echo Bridge on the cable.", "note");
  ensureWorker();
  try {
    await cur.link.send(`vox on ${sources()}\r`);
    const r = await cur.link.waitFor(/VOX (on|ERR.*)|unknown command/, 3000);
    if (!r[1] || r[1].startsWith("ERR")) return msg(r[1] ? r[1] : "This unit's firmware has no transcript stream yet. Update it on the Update tab first.", "note");
  } catch {
    return msg("The unit didn't answer. Try again.", "bad");
  }
  listening = true;
  clearInterval(keepTimer);
  keepTimer = setInterval(() => api.current()?.link.send(`vox on ${sources()}\r`).catch(() => {}), KEEP_MS);
  msg("Listening. Each time someone talks, a line appears here a few seconds after they stop.", "ok");
  drawButtons();
}

export async function stopTranscript(quiet) {
  clearInterval(keepTimer);
  if (listening) {
    listening = false;
    finishSegment();
    try {
      await api.current()?.link.send("vox off\r");
    } catch {}
  }
  if (!quiet) msg("Stopped.");
  $("v-live").textContent = "";
  drawButtons();
}

// ------------------------------------------------------------ drawing
const hhmmss = (d) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
function draw() {
  const el = $("v-lines");
  if (!lines.length) {
    el.innerHTML = `<div class="empty">Nothing yet. Press Start, then talk on the cave line or into the Bridge.</div>`;
  } else {
    el.innerHTML = lines
      .map((l) => {
        const t =
          l.state === "done" ? esc(l.text)
          : l.state === "empty" ? `<i class="dim">(no words heard)</i>`
          : l.state === "error" ? `<i class="bad">couldn't transcribe: ${esc(l.text)}</i>`
          : l.state === "working" ? `<i class="dim">writing it down…</i>`
          : `<i class="dim">waiting…</i>`;
        return `<div class="vline"><span class="vt">${hhmmss(l.at)}</span><span class="vs">${esc(l.src)}</span><span class="vx">${t}${l.gap ? ` <i class="dim">(some audio lost)</i>` : ""}</span><button class="vp" data-id="${l.id}" title="Play this part" aria-label="Play">▶</button></div>`;
      })
      .join("");
    el.scrollTop = el.scrollHeight;
  }
  const any = lines.some((l) => l.state === "done");
  $("v-copy").disabled = $("v-save").disabled = !any;
  $("v-clear").disabled = !lines.length;
}
function drawButtons() {
  $("v-start").hidden = listening;
  $("v-stop").hidden = !listening;
  $("v-model").disabled = listening;
}
function asText() {
  return lines.filter((l) => l.state === "done").map((l) => `${l.at.toLocaleString()}  ${l.src}: ${l.text}`).join("\n") + "\n";
}
function play(id) {
  const l = lines.find((x) => x.id === id);
  if (!l) return;
  audioCtx ||= new AudioContext();
  const b = audioCtx.createBuffer(1, l.pcm.length, 8000);
  b.copyToChannel(l.pcm, 0);
  const s = audioCtx.createBufferSource();
  s.buffer = b;
  s.connect(audioCtx.destination);
  s.start();
}

export function initTranscript(hooks) {
  api = hooks;
  $("v-start").addEventListener("click", start);
  $("v-stop").addEventListener("click", () => stopTranscript());
  $("v-lines").addEventListener("click", (e) => {
    const b = e.target.closest(".vp");
    if (b) play(+b.dataset.id);
  });
  for (let i = 0; i < 4; i++)
    $("v-src" + i).addEventListener("change", () => listening && api.current()?.link.send(`vox on ${sources()}\r`));
  $("v-copy").addEventListener("click", () => navigator.clipboard.writeText(asText()));
  $("v-save").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([asText()], { type: "text/plain" }));
    a.download = `echo-transcript-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "")}.txt`;
    a.click();
  });
  $("v-clear").addEventListener("click", () => {
    lines.length = 0;
    queue.length = 0;
    draw();
  });
  draw();
  drawButtons();
}
