// Live monitor and network view (web/flasher, Echo Chamber).
//
// Everything travels as Echo Bus frames (packets.js, src/telemetry/packet.h),
// the same frames the cave network will carry. After `mon on` the unit sends
// its status frame 4 times a second as a line "BUS <hex>"; frames it relays
// from the cave network will come up the same way, once that exists (each
// unit passes a frame on once it has decoded and checked it, Sam 2026-12-14).
// Its normal log lines ("[app] PTT talk", "[power] quiet ...") are the event
// log. The bus console can also send a frame: the unit checks it and puts it
// out on the cave network unchanged (debugging).
//
// "Show sample data" plays made-up records so the layout can be judged
// without a unit; the page marks it SAMPLE DATA everywhere.

import { sn } from "./hwid.js";
import { initTests, testsOnLine } from "./tests.js";
import { boardGone, boardsShown, initBoards, unitSeen } from "./boards.js";
import { initTranscript, transcriptOnLine, stopTranscript, drawTranscript } from "./transcript.js";
import { initLoop, takeLoop, loopLive, loopGone, startLoopDemo, stopLoopDemo, sampleTimes } from "./audio-loop.js";
import { initPaths, takePaths, clearPaths, pathsRestarted } from "./audio-paths.js";
import { initSleep, takeSleep, takeSleepLog, takeSleepPower, clearSleep, drawSleep, sleepLive, powerHtml, dur } from "./sleep.js";
import { initPower, takePowerUse, takePowerTrend, takePowerState, takeCell, clearPower, drawPowerTab, powerLive, powerSample } from "./power.js";
import { initCave, takeLine, takeLineLog, takeCavePower, clearCave, drawCave, caveLive, caveSample } from "./cave.js";
import { mapVoice, drawMap, clearMap, heardLegacy, thatWasMe } from "./map.js";
import { initLights } from "./lights.js";
import { initTerminal, terminalOnLine, terminalConnected, drawTerminal } from "./terminal.js";
import { initJobs, takeJobs, takeJobSlow, takeJobsCpu, clearJobs, drawJobs, jobsLive, jobsSample } from "./mainloop.js";
import { fromHex, toHex, parseFrame, decodeStatus, decodeLog, encodeStatus, describeFrame, decodeBattery, decodeAudio, decodeHello, serialName, decodeCpu, encodeCpu, decodePower, encodePower, encodeFrame, decodeLoop, decodeSleep, decodeSleepLog, encodeSleep, encodeSleepLog, decodePowerUse, decodePowerTrend, decodeLine, decodeLineLog, decodeJobs, decodeJobSlow, talkLasts, DEV, MSG } from "./packets.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const DEV_NAME = { EchoBridgeV2: "Echo Bridge V2", EchoPhoneV2: "Echo Phone V2", EchoPhoneV1: "Echo Phone V1" };
const KEEPALIVE_MS = 60000; // the unit stops after 180 s without one
const STALE_MS = 2000;
const MAX_LINES = 2000;

const IN_NAMES = { cave: "Cave line", hsmic: "Headset mic", mic: "Built-in mic", radio: "Radio", cell: "Cell phone" };
const OUT_NAMES = { cave: "Cave line", radio: "Radio", hs: "Headset", spk: "Speaker", cell: "Cell phone" };
const ALC_NAMES = { cave: "Cave line", hsmic: "Headset mic", mic: "Built-in mic", radio: "Radio" };
const ERLE_NAMES = { spk: "Speaker", line: "Cave line", hs: "Headset" };
const LINE_STATE = {
  phones: ["Phones on the line", "on"],
  open: ["No phones (line open)", "warn"],
  shorted: ["Line shorted", "bad"],
  unknown: ["Not checked yet", ""],
};
const PWR = { active: "Awake", quiet: "Quiet: amps off, LEDs dim", dark: "Idle on USB: LEDs off" };
const CHG = { battery: "On battery", usb: "On USB, not charging", charging: "Charging", full: "Charged" };

let api = null; // { connect(), current() } from flasher.js
const TABS = ["home", "update", "network", "settings", "transcript", "tests", "monitor", "loop", "audio", "paths", "power", "sleep", "line", "log", "terminal", "hwid"];
// The tabs with a live view, and what their element ids start with. Those in WIDE fill the page.
const LIVE = { monitor: "m", network: "n", audio: "a", paths: "f", sleep: "z", power: "w", line: "c", loop: "j" };
const WIDE = ["network", "audio", "paths", "sleep", "power", "line", "loop", "terminal", "hwid"];
const each = (what) => Object.values(LIVE).map((p) => $(p + "-" + what)).filter(Boolean);
const staleMsgs = () => each("stale").filter((e) => !["a-stale", "f-stale"].includes(e.id)); // the audio tabs have their own
// Where each tab says how starting it went.
const startMsgs = () => Object.values(LIVE).map((p) => $(p + "-cmsg") || $(p + "-msg"));
let tab = "home";
const onAudio = () => tab === "audio" || tab === "paths"; // both draw the audio reports
let mode = null; // null | "live" | "demo"
let localLabel = ""; // this unit's custom name (`name`), "" = none
// An Echo Phone has no radio, no cell phone port and no power button: what's only about
// those has the class "nophone" and hides (Sam, 2026-12-31).
const fitPage = (dev) => document.body.classList.toggle("ephone", dev === "EchoPhoneV2");
let rec = null, lastAt = 0, localId = null, lastSent = { hex: "", at: 0 };
let power = null; // this unit's last MSG_POWER, plus since / slept (ms); null = none (Echo Phone, older firmware)
let keepTimer = null, staleTimer = null, demoTimer = null;
const units = new Map(); // id -> { rec, at }: the last STATUS
// Units heard on the cave line (BATTERY / AUDIO / HELLO broadcasts, Sam
// 2026-12-18: a graphical card per unit): id -> { dev, at, bat, audio, hello, db, n }
const heard = new Map();
const events = [];
const bus = [];

// ---------------------------------------------------------------- helpers
const clock = (d = new Date()) => d.toTimeString().slice(0, 8);
function uptime(ms) {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`;
}
const sign = (v) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(1);
function msg(el, text, kind = "") {
  el.className = "msg " + kind;
  el.textContent = text;
}
function save(name, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");

// ---------------------------------------------------------------- meters
// Smoothed on the page: instant rise, 20 dB/s fall, 1.5 s peak hold.
const meters = new Map(); // key -> { target, shown, peak, peakAt, el }
let meterKeys = "";
function buildMeters(r) {
  const keys = ["in", ...Object.keys(r.in || {}), "out", ...Object.keys(r.out || {})].join(",");
  if (keys === meterKeys) return;
  meterKeys = keys;
  meters.clear();
  let h = "";
  for (const grp of ["in", "out"]) {
    if (!r[grp]) continue;
    h += `<div class="sub2">${grp === "in" ? "Coming in" : "Going out"}</div>`;
    for (const k of Object.keys(r[grp])) {
      const names = grp === "in" ? IN_NAMES : OUT_NAMES;
      const label = grp === "in" && k === "mic" && r.dev === "EchoPhoneV2" ? "Mics (beam)" : names[k] || k;
      const id = `${grp}.${k}`;
      h += `<span class="lab" data-m="${id}">${esc(label)}</span><span class="meter" data-m="${id}"><i></i><b hidden></b></span><span class="val" data-m="${id}">—</span>`;
    }
  }
  h += `<span></span><span class="scale"><span>−60</span><span>−40</span><span>−20</span><span>0</span></span><span></span>`;
  $("m-levels").innerHTML = h;
  for (const el of $("m-levels").querySelectorAll(".meter")) {
    const id = el.dataset.m;
    meters.set(id, {
      target: -99, shown: -99, peak: -99, peakAt: 0, off: false,
      bar: el.querySelector("i"), mark: el.querySelector("b"),
      val: $("m-levels").querySelector(`.val[data-m="${id}"]`),
      row: $("m-levels").querySelectorAll(`[data-m="${id}"]`),
    });
  }
}
function feedMeters(r) {
  buildMeters(r);
  const plug = r.plug || {};
  for (const grp of ["in", "out"]) {
    for (const [k, v] of Object.entries(r[grp] || {})) {
      const m = meters.get(`${grp}.${k}`);
      if (!m) continue;
      m.target = v;
      // A port with nothing plugged in shows as off rather than silent.
      m.off = (k === "radio" && plug.radio === 0) || ((k === "hsmic" || k === "hs") && plug.hs === 0) ||
        (k === "cell" && r.talk && r.talk.call === 0 && v <= -99);
    }
  }
}
let lastFrame = performance.now();
function animate(now) {
  const dt = Math.min(0.2, (now - lastFrame) / 1000);
  lastFrame = now;
  for (const m of meters.values()) {
    m.shown = m.target >= m.shown ? m.target : Math.max(m.target, m.shown - 20 * dt);
    if (m.target >= m.peak || now - m.peakAt > 1500) {
      m.peak = m.target;
      m.peakAt = now;
    }
    const pos = (db) => Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
    m.bar.style.width = pos(m.shown).toFixed(1) + "%";
    m.mark.hidden = m.peak <= -60;
    m.mark.style.left = `calc(${pos(m.peak).toFixed(1)}% - 2px)`;
    m.val.textContent = m.off ? "—" : m.target <= -99 ? "quiet" : Math.round(m.target);
    for (const el of m.row) el.classList.toggle("off", m.off);
  }
  requestAnimationFrame(animate);
}

// ---------------------------------------------------------------- cards
function chip(text, cls = "") {
  return `<span class="chip ${cls}">${esc(text)}</span>`;
}
function render(r) {
  const dev = DEV_NAME[r.dev] || r.dev;
  const clk = r.utc ? `clock ${clock(new Date(r.utc * 1000))}` : r.utc === null ? "clock not set" : "";
  $("z-who").innerHTML = $("a-who").innerHTML = $("f-who").innerHTML = $("m-who").innerHTML = `${esc(localLabel || dev)}<small>${localLabel ? esc(dev) + " · " : ""}${esc(r.id)} · up ${esc(uptime(r.t))}${clk ? " · " + esc(clk) : ""}</small>`;

  // Power
  const b = r.bat || {};
  let p;
  if (!b.in) p = `<div class="big">No battery</div><p class="stale">Running on USB alone.</p>`;
  else
    p = `<div class="big">${b.pct ?? "—"}<small>%</small></div>
      <div class="batt" aria-hidden="true"><i style="width:${Math.max(0, Math.min(100, b.pct ?? 0))}%"></i></div>`;
  p += `<dl class="state"><dt>Supply</dt><dd>${esc(CHG[b.chg] || b.chg || "—")}</dd>`;
  if (b.in && b.mv) p += `<dt>Voltage</dt><dd>${(b.mv / 1000).toFixed(2)} V</dd>`;
  if (b.ma != null) p += `<dt>Draw</dt><dd>${Math.abs(b.ma)} mA ${b.ma < 0 ? "from the battery" : "into the battery"}</dd>`;
  if (!power) p += `<dt>State</dt><dd>${esc(PWR[r.pwr] || r.pwr || "—")}</dd>`; // else it has its own card
  if (r.cpu != null) p += `<dt>Audio CPU</dt><dd>${r.cpu} %</dd>`;
  $("m-power").innerHTML = p + "</dl>";

  // Right now
  const t = r.talk || {};
  let n = `<dl class="state">`;
  if (r.line) {
    const [txt, cls] = LINE_STATE[r.line] || [r.line, ""];
    n += `<dt>Cave line</dt><dd>${chip(txt, cls)}</dd>`;
  }
  n += `<dt>Ring</dt><dd>${r.ring === "in" ? chip("Ringing in", "on") : r.ring === "out" ? chip("Ringing out", "on") : "—"}</dd>`;
  n += `<dt>Talking</dt><dd class="chips">`;
  n += chip(t.hs ? "Headset PTT" : "PTT", t.ptt ? "on" : "");
  n += chip("Cave voice", t.cave ? "on" : "");
  if ("radio" in t) n += chip("Radio", t.radio ? "on" : "");
  if ("call" in t) n += chip("Cell call", t.call ? "on" : "");
  $("m-now").innerHTML = n + "</dd></dl>";

  // Gain riders and echo cancellers
  let d = `<table class="nums"><tr><th colspan="2">Level control (ALC gain)</th></tr>`;
  for (const [k, v] of Object.entries(r.alc || {})) d += `<tr><td>${esc(ALC_NAMES[k] || k)}</td><td>${sign(v)} dB</td></tr>`;
  d += `<tr><th colspan="2">Echo cancellers (echo removed)</th></tr>`;
  for (const [k, v] of Object.entries(r.erle || {}))
    d += `<tr><td>${esc(ERLE_NAMES[k] || k)}</td><td>${v == null ? "off" : v.toFixed(1) + " dB"}</td></tr>`;
  $("m-dsp").innerHTML = d + "</table>";

  // Volume and plugs
  const vol = r.vol || [];
  const bar = (lvl) => `<div class="steps10" role="img" aria-label="${lvl} of 10">${Array.from({ length: 10 }, (_, i) => `<i class="${i < lvl ? "on" : ""}"></i>`).join("")}</div>`;
  const pl = r.plug || {};
  let v = `<div>Speaker <b>${vol[0] === 0 ? "muted" : (vol[0] ?? "—") + " / 10"}</b></div>${bar(vol[0] || 0)}`;
  v += `<div>Headset <b>${(vol[1] ?? "—") + " / 10"}</b></div>${bar(vol[1] || 0)}<div class="chips">`;
  v += chip("Headset", pl.hs ? "on" : "");
  if ("radio" in pl) v += chip(pl.keyed ? "Radio · sending" : "Radio", pl.radio ? "on" : "");
  if ("phone" in pl) v += chip("Cell phone", pl.phone ? "on" : "");
  if ("usb" in pl) v += chip(pl.usb ? "Phone USB link up" : "Phone USB link down", pl.usb ? "on" : "");
  $("m-vol").innerHTML = v + "</div>";

  // Mic beam (Echo Phone)
  const bm = r.beam;
  $("m-beamcard").hidden = !bm;
  if (bm) {
    const a = ((bm.az - 90) * Math.PI) / 180;
    const ticks = Array.from({ length: 8 }, (_, i) => {
      const q = ((i * 45 - 90) * Math.PI) / 180;
      return `<circle cx="${60 + Math.cos(q) * 48}" cy="${60 + Math.sin(q) * 48}" r="${i * 45 === bm.az ? 6 : 3}" fill="${i * 45 === bm.az ? "#6cc3b5" : "#2a3136"}"/>`;
    }).join("");
    $("m-beam").innerHTML = `<div class="dial"><svg viewBox="0 0 120 120" role="img" aria-label="Beam pointing ${bm.az} degrees">
      <circle cx="60" cy="60" r="48" fill="none" stroke="#2a3136" stroke-width="2"/>${ticks}
      <line x1="60" y1="60" x2="${60 + Math.cos(a) * 40}" y2="${60 + Math.sin(a) * 40}" stroke="#6cc3b5" stroke-width="3" stroke-linecap="round"/>
      <circle cx="60" cy="60" r="5" fill="#e8e2d6"/><text x="60" y="9" text-anchor="middle" font-size="9" fill="#9aa39f">logo</text></svg>
      <dl class="state"><dt>Pointing</dt><dd>${bm.az}°</dd><dt>Spread</dt><dd>${bm.spread.toFixed(1)} dB</dd><dt>Switches</dt><dd>${bm.sw}</dd><dt>Beam</dt><dd>${bm.on ? "on" : "off (mic A only)"}</dd></dl></div>`;
  }
}

// Power state card (Sam, 2026-12-26): which of the Bridge's five power states
// it's in, what keeps it there and what comes next. The words are in sleep.js.
function takePower(p) {
  const now = Date.now(), was = power;
  p.since = was && was.state === p.state ? was.since : now;
  p.slept = was?.slept || 0;
  if (was?.state === "asleep" && p.state !== "asleep") p.slept = now - was.since;
  power = p;
  lastAt = now;
  staleMsgs().forEach((e) => (e.textContent = ""));
  drawPower();
  takeSleepPower(p);
  takePowerState(p);
  takeCavePower(p);
  if (mode === "live" && dozing(was) && !dozing()) followTab(); // what had to wait while it slept
}
function drawPower() {
  $("m-pstcard").hidden = !power;
  if (power) $("m-pst").innerHTML = powerHtml(power);
}

// Processor card (Sam, 2026-12-20): both cores, the audio task's share of
// each 10 ms block, and every task, busiest first.
const TASK_NAMES = {
  audio: "Audio mixer and DSP", spkaec: "Echo canceller worker (core 0)", loopTask: "Main loop: app, console, LEDs",
  IDLE0: "Idle, core 0", IDLE1: "Idle, core 1", TinyUSB: "USB (cell phone port)", usbd: "USB (cell phone port)",
  esp_timer: "System timers", ipc0: "System (core 0)", ipc1: "System (core 1)", "Tmr Svc": "Timer service",
  uac_spk: "USB speaker stream", uac_mic: "USB mic stream", sys_evt: "System events", arduino_events: "System events",
};
function drawCpu(c) {
  $("m-cpucard").hidden = false;
  const pc = (v) => (v == null ? "—" : `${v.toFixed(v < 10 ? 1 : 0)} %`);
  const bar = (v, warn, idle) => `<div class="cbar${idle ? " idle" : v != null && v >= warn ? " hot" : ""}"><i style="width:${Math.min(100, v || 0)}%"></i></div>`;
  let h = `<div class="cores">`;
  c.cores.forEach((v, i) => (h += `<div><div class="crow"><span>Core ${i}</span><b>${pc(v)}</b></div>${bar(v, 80)}</div>`));
  h += `<div><div class="crow"><span>Audio task, each 10 ms block</span><b>${pc(c.audioAvg)} <small>worst ${pc(c.audioWorst)}</small></b></div>${bar(c.audioAvg, 70)}</div></div>`;
  if (!c.perTask) {
    h += `<p class="small">Per-task figures need firmware built with FreeRTOS run-time stats (in the build from Dec 20 on; it takes one full rebuild).</p>`;
  } else {
    h += `<table class="nums tasks"><tr><th>Task</th><th>Core</th><th>Load</th><th>Stack left</th></tr>`;
    for (const t of c.tasks) {
      const nice = TASK_NAMES[t.name];
      h += `<tr><td><b>${esc(t.name)}</b>${nice ? `<small>${esc(nice)}</small>` : ""}</td><td>${t.core ?? "either"}</td><td>${pc(t.load)}${bar(t.load, 80, t.name.startsWith("IDLE"))}</td><td${t.stack < 256 ? ' class="warnc"' : ""}>${t.stack} B</td></tr>`;
    }
    h += `</table><p class="small">Over the last ${(c.windowMs / 1000).toFixed(1)} s. Load is the share of one core. Stack left is the least the task has ever had free since boot; red under 256 B.</p>`;
  }
  $("m-cpu").innerHTML = h;
}

// ---------------------------------------------------------------- event log and bus console
function addEvent(line) {
  events.push({ at: new Date(), line });
  if (events.length > MAX_LINES) events.shift();
  drawEvents();
}
function drawEvents() {
  const f = $("m-filter").value.trim().toLowerCase();
  const el = $("m-events");
  const stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
  el.innerHTML = events
    .filter((e) => !f || e.line.toLowerCase().includes(f))
    .slice(-500)
    .map((e) => {
      const m = e.line.match(/^\[(\w+)\]\s*(.*)$/);
      return `<span class="t">${clock(e.at)}</span>  ` + (m ? `<span class="k">${esc(m[1].padEnd(6))}</span> ${esc(m[2])}` : esc(e.line));
    })
    .join("\n");
  if (stick) el.scrollTop = el.scrollHeight;
}
function busLine(kind, id, type, body) {
  if ($("n-pause").checked) return;
  bus.push({ at: new Date(), kind, id, type, body });
  if (bus.length > MAX_LINES) bus.shift();
  drawBus();
}
function drawBus() {
  const f = $("n-filter").value.trim().toLowerCase();
  const el = $("n-bus");
  const stick = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
  const rows = bus.filter((b) => (b.kind !== "mon" || $("n-status").checked) && (!f || `${b.id} ${b.type} ${b.body}`.toLowerCase().includes(f)));
  el.innerHTML = rows.length
    ? rows
        .slice(-500)
        .map((b) => `<span class="t">${clock(b.at)}</span>  <span class="k">${esc(b.id.padEnd(8))}</span> ${esc(b.type.padEnd(7))} ${esc(b.body)}`)
        .join("\n")
    : `<span class="t">No messages from other units yet${mode === "live" ? ". Tick “This device's status” to see what the unit on the cable reports" : ""}.</span>`;
  if (stick) el.scrollTop = el.scrollHeight;
}
// Compact one-line form of a record for the console.
function brief(o) {
  const skip = new Set(["id", "from", "dev", "type", "t", "raw", "seq", "utc"]);
  const part = (k, v) => (v && typeof v === "object" && !Array.isArray(v) ? `${k}{${Object.entries(v).map(([a, b]) => `${a}:${b}`).join(" ")}}` : `${k}:${Array.isArray(v) ? v.join("/") : v}`);
  return Object.entries(o).filter(([k, v]) => !skip.has(k) && v !== undefined).map(([k, v]) => part(k, v)).join("  ");
}

// ---------------------------------------------------------------- unit cards
const PORT_NAME = { cave: "Cave line", headset: "Headset", local: "Speaker / mic", radio: "Radio", cell: "Cell phone" };
const pctOf = (db) => (db === undefined ? 0 : Math.max(0, Math.min(100, ((db + 60) / 60) * 100)));
function heardFrame(h) {
  if (h.id === localId) return; // our own broadcast heard back through the hybrid
  const u = heard.get(h.id) || { dev: h.dev, n: 0 };
  u.dev = h.dev || u.dev;
  u.at = Date.now();
  u.n++;
  if (h.msg === MSG.BATTERY) {
    u.bat = decodeBattery(h.payload) || u.bat;
    if (h.dev === "EchoPhoneV1") talked(u); // it sends this after each talk
  }
  else if (h.msg === MSG.AUDIO) {
    (u.audio = decodeAudio(h.payload) || u.audio), (u.audioAt = u.at);
    if (h.dev === "EchoPhoneV1" && !(u.audio?.talk & 3)) talked(u);
  }
  else if (h.msg === MSG.RING && h.payload.length >= 2) (u.ringAt = h.payload[0] | h.payload[1] ? u.at : 0), (u.rangAt = u.at);
  else if (h.msg === MSG.HELLO) (u.hello = decodeHello(h.payload) || u.hello) && learnName(h.id, u.hello.label);
  else if (h.msg === MSG.STATUS) u.st = decodeStatus(h.payload, h) || u.st;
  // An Echo Phone V1 sends nothing while it talks, so it isn't.
  if (h.dev === "EchoPhoneV1" && h.msg !== MSG.AUDIO && u.audio) u.audio.talk = 0;
  heard.set(h.id, u);
  pingFrom(h);
  drawCards();
  drawMap(mapState());
}
// An Echo Phone V1 is done talking. If its first message got lost, or with firmware that only says so
// afterwards, the speech until now was its.
function talked(u) {
  u.talkedAt = u.at;
  thatWasMe();
}
// STATUS comes every ~30 s: late at 45 s (Sam). Older firmware only sends BATTERY, every ~60 s.
// An Echo Phone V1 only says its name every 10 min, and can't hear whether it got through: two may be lost.
const isLate = (u, now) => now - u.at > (u.st ? 45000 : u.dev === "EchoPhoneV1" ? 32 * 60000 : 150000);
function heardAgo(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`;
}
// Every unit on the line, one card each, the one on the cable first (Sam,
// 2026-12-28: this and the "On the line" list were the same thing twice).
function drawCards() {
  if ($("p-network").hidden) return;
  const now = Date.now(), here = localId && units.get(localId);
  const ids = [...(here ? [localId] : []), ...[...heard.keys()].filter((id) => id !== localId)]; // the map's order
  $("n-cards").innerHTML = ids.map((id) => card(id, now)).join("") || `<div class="empty">Waiting for the unit…</div>`;
  $("n-none").hidden = ids.some((id) => id !== localId);
}
function card(id, now) {
  const local = id === localId, at = units.get(id), name = nameOf(id);
  const u = local ? { dev: at.rec.dev, at: at.at, st: at.rec } : heard.get(id);
  const stale = !local && isLate(u, now);
  const a = u.audio, st = u.st;
  // BATTERY has the most detail; until one arrives, use STATUS's battery.
  const b = u.bat || (st && { pct: st.bat.pct ?? undefined, mv: st.bat.mv, ma: st.bat.ma ?? undefined, present: !!st.bat.in, charging: st.bat.chg === "charging", usb: st.bat.chg !== "battery", full: st.bat.chg === "full" });
  let h = `<div class="ucard${stale ? " stale" : ""}"><header><b>${esc(name || id)}</b>${local ? `<span class="chip on here">This device</span>` : ""}<small>${name ? esc(id) + " · " : ""}${esc(DEV_NAME[u.dev] || u.dev || "")} · ${local ? "on the USB cable" : `heard ${heardAgo(now - u.at)}`}</small></header>`;
  if (b) {
    const cls = b.critical ? " crit" : b.low ? " low" : "";
    const bits = [b.present ? "" : "NO CELL", b.charging ? "charging" : "", b.usb ? "USB" : "", b.full ? "full" : "", b.fault ? "FAULT" : ""].filter(Boolean).join(" · ");
    h += `<div class="row"><span class="lab">Battery</span><div class="gauge${cls}" role="img" aria-label="${b.pct ?? "unknown"} percent"><i style="width:${b.pct ?? 0}%"></i></div><span class="v">${b.pct ?? "—"} %</span></div>`;
    h += `<div class="foot">${b.mv ? (b.mv / 1000).toFixed(2) + " V" : ""}${b.ma !== undefined ? " · " + b.ma + " mA" : ""}${b.tempC !== undefined ? " · " + b.tempC + " °C" : ""}${bits ? " · " + bits : ""}</div>`;
  }
  if (u.db !== undefined)
    h += `<div class="row"><span class="lab">Signal</span><div class="lv" role="img" aria-label="${u.db} dBFS"><i style="width:${Math.max(0, Math.min(100, ((u.db + 100) / 80) * 100))}%"></i></div><span class="v">${u.db.toFixed(0)} dB</span></div>`;
  if (a) {
    if (a.ports.length) h += `<div class="pm"><span></span><span class="h">In</span><span class="h">Out</span>`; // an Echo Phone V1 can't measure levels
    for (const p of a.ports)
      h += `<span class="lab">${esc(PORT_NAME[p.name] || p.name)}</span><div class="lv${p.receiving ? " act" : ""}" title="${p.in ?? "–"} dBFS"><i style="width:${pctOf(p.in)}%"></i></div><div class="lv${p.sending ? " act" : ""}" title="${p.out ?? "–"} dBFS"><i style="width:${pctOf(p.out)}%"></i></div>`;
    h += `${a.ports.length ? "</div>" : ""}<div class="foot">Speaker vol ${a.volSpk}/10 · headset ${a.volHs}/10${a.sidetone == null ? "" : ` · sidetone ${a.sidetone ? a.sidetone + "/10" : "off"}`}${a.plug & 1 ? " · headset in" : ""}${a.plug & 2 ? " · radio" : ""}${a.plug & 8 ? " · cell phone" : ""}</div>`;
  }
  if (st) {
    const talk = [st.talk?.ptt ? "PTT" : "", st.talk?.radio ? "radio in" : "", st.talk?.call ? "cell call" : "", st.talk?.cave ? "cave voice" : ""].filter(Boolean).join(", ");
    const bits = [st.pwr, st.line ? "line " + st.line : "", st.ring ? "ringing " + st.ring : "", talk ? "talking: " + talk : "", st.cpu ? "CPU " + st.cpu + " %" : "", "up " + heardAgo(st.t).replace(" ago", "")].filter(Boolean);
    h += `<div class="foot">${esc(bits.join(" · "))}</div>`;
  }
  if (u.hello) h += `<div class="foot">Firmware ${esc(u.hello.fw)} · bus v${u.hello.busVer}</div>`;
  if (local) h += api.current()?.info.version ? `<div class="foot">Firmware ${esc(api.current().info.version)}</div>` : "";
  else h += `<div class="foot">${u.n} message${u.n === 1 ? "" : "s"}</div>`;
  return h + `</div>`;
}

// ---------------------------------------------------------------- map
// What the map draws: the unit on the cable, then the others in the order they
// were first heard. Their talk comes from AUDIO alone (every 2 s while it lasts, and
// at the end): STATUS is 30 s old by the time the next one comes.
// A unit sends MSG_RING twice (Sam, 2026-12-31): just before it rings, with how long at most,
// and after it with 0, in case the first got lost. Either tells who it was; it's shown as
// ringing for as long as this unit hears the ring, 5 s at most.
const RING_SOON_MS = 1500, RING_LAST_MS = 7000;
function mapOthers(now = Date.now()) {
  const rung = units.get(localId)?.rec?.ring === "in";
  const rings = (u) => (rung ? now - (u.rangAt || 0) < RING_LAST_MS : now - (u.ringAt || 0) < RING_SOON_MS);
  return [...heard].filter(([id]) => id !== localId).map(([id, u]) => {
    const a = u.audio && now - u.audioAt < talkLasts(u.dev) ? u.audio : null, t = a?.talk || 0, b = u.bat || (u.st?.bat.in ? { pct: u.st.bat.pct, charging: u.st.bat.chg === "charging" } : null);
    const plug = u.audio ? u.audio.plug : null;
    return {
      id, dev: u.dev, name: nameOf(id), at: u.at, ring: rings(u) ? "out" : "", rangAt: u.rangAt, talkedAt: u.talkedAt, late: isLate(u, now), sending: !!(t & (1 | 2 | 8 | 16)), // as LOCAL_TALK in src/line/linenet.cpp
      talk: { ptt: t & 3, hs: t & 2, radio: t & 8, call: t & 16, caller: a?.ports.some((p) => p.name === "cell" && p.receiving) },
      batt: b?.pct == null ? null : b, plug: plug == null ? u.st?.plug : { hs: plug & 1, radio: plug & 2, phone: plug & 8 },
    };
  });
}
function mapState() {
  const r = localId && units.get(localId)?.rec;
  if (!r) return { units: [] };
  const here = {
    id: localId, dev: r.dev, name: nameOf(localId), local: true, at: lastAt, asleep: power?.state === "asleep", ring: r.ring,
    talk: { ...r.talk, caller: r.in?.cell > -50 }, plug: r.plug, batt: r.bat.in && r.bat.pct != null ? { pct: r.bat.pct, charging: r.bat.chg === "charging" } : null,
  };
  const others = mapOthers();
  return { units: [here, ...others], line: r.line };
}

// ---------------------------------------------------------------- ping
// Every awake unit on the line checks in at once (Sam, 2026-12-28: when the Cave
// Network tab opens, and a button). The unit on the cable asks, and says when all have had
// their chance (src/line/ping.h): "PING sent", then "PING done, 3 answered".
let pingAt = 0; // when it was asked, 0 = not now
const pingHeard = new Set();
function pingSay(text, kind = "") {
  msg($("n-pingmsg"), text, kind);
  $("n-ping").disabled = !!pingAt || mode !== "live";
}
async function ping(byHand) {
  const link = api.current()?.link;
  if (!link || mode !== "live" || pingAt) return;
  const asleep = power?.state === "asleep" || power?.state === "ready";
  if (asleep && !byHand) return pingSay("This device is asleep, so nobody was asked. Ping wakes it.", "note");
  pingAt = Date.now();
  pingHeard.clear();
  pingSay("Asking who's there…");
  try {
    if (asleep) { // the first characters only wake it
      const wait = power.state === "ready" ? 5000 : 2000;
      await link.send("\r\r\r\r");
      await new Promise((ok) => setTimeout(ok, wait));
      await link.send("\r");
    }
    await link.send("modem ping\r");
    const r = await link.waitFor(/^\s*PING sent|^\s*modem \[/, 3000);
    if (/PING/.test(r[0])) return; // pingLine() has the rest
    pingAt = 0;
    pingSay("This device's firmware can't ping yet. Update it on the Update tab.", "note");
  } catch {
    if (!pingAt) return; // disconnected meanwhile
    pingAt = 0;
    pingSay("The device didn't answer. Try again.", "bad");
  }
}
function pingLine(line) {
  const m = line.match(/^\s*PING (?:(sent)|done, (\d+) answered)\s*$/);
  if (!m) return;
  if (m[1]) {
    pingAt = Date.now();
    pingHeard.clear();
    return pingSay("Asking who's there…");
  }
  pingAt = 0;
  const n = +m[2];
  pingSay(n ? `${n} other device${n === 1 ? "" : "s"} answered.` : "No other device answered. A device that's asleep doesn't hear a ping.", n ? "ok" : "note");
}
function pingFrom(h) {
  if (!pingAt || (h.msg !== MSG.STATUS && h.msg !== MSG.HELLO)) return;
  pingHeard.add(h.id);
  pingSay(`Asking who's there… ${pingHeard.size} so far.`);
}
// Nothing for this long: the line is in use, or the unit is ringing or asleep.
function pingLate() {
  if (!pingAt || Date.now() - pingAt < 40000) return;
  pingAt = 0;
  pingSay("Couldn't finish: the line was in use or this device went to sleep. Try again.", "note");
}
function pingStop() {
  pingAt = 0;
  pingSay("");
}

// ---------------------------------------------------------------- names
// A unit only says its name every 10 minutes, so this browser remembers the
// names it has heard, by unit ID.
const NAMES = "ec-unit-names";
let names = {};
try { names = JSON.parse(localStorage.getItem(NAMES)) || {}; } catch {}
for (const id in names) names[id] = serialName(names[id]);
function learnName(id, name) {
  if (mode === "demo" || !id || (names[id] || "") === name) return;
  if (name) names[id] = name;
  else delete names[id];
  try { localStorage.setItem(NAMES, JSON.stringify(names)); } catch {}
  drawTranscript();
}
const nameOf = (id) => (id === localId ? localLabel : heard.get(id)?.hello ? heard.get(id).hello.label : mode === "demo" ? "" : names[id]) || "";
// The unit on the cable: at connect, and whenever it's changed here or on the console.
function setLocalName(name) {
  localLabel = name;
  learnName(localId, name);
  api.named(name);
  if (rec && mode) render(rec);
  drawCards();
  drawTranscript();
  if (tab === "settings") drawName();
}

// ---------------------------------------------------------------- incoming lines
let nameHeard = null; // the unit's name, when it came while the sample data was still on
// sample = made up here, for the live tabs alone: never among what a unit prints (Sam, 2026-12-31).
const sampleLine = (line) => mode === "demo" && onLine(line, true);
function onLine(line, sample = false) {
  if (!sample) {
    terminalOnLine(line);
    testsOnLine(line);
    transcriptOnLine(line);
    if (mode === "demo") { // a unit is being connected: onConnected() ends the sample
      const n = line.match(/^\s*NAME(?: (.*?))?\s*$/);
      if (n) nameHeard = n[1] || "";
      if (!logReading) return;
    }
  }
  if (/^VOX [A-Za-z0-9+/=]{16,}/.test(line)) return; // transcript audio, not an event
  const nm = line.match(/^\s*NAME(?: (.*?))?\s*$/); // the answer to `name`, typed here or by the page
  if (nm && !sample && mode !== "demo") setLocalName(nm[1] || "");
  let m;
  // Names are worth keeping without the live view too: the Transcript tab shows them.
  if (!mode && (m = line.match(/BUS ([0-9A-Fa-f]{18,})\s*$/))) {
    const h = parseFrame(fromHex(m[1]));
    if (h.ok && h.msg === MSG.HELLO) heardFrame(h);
  }
  if (!mode && !logReading) return;
  if (mode === "live") pingLine(line);
  // After 3 min asleep without a keepalive a unit on battery stops its reports, so we'd
  // never hear that it woke. It still says so in words.
  if (mode === "live" && dozing() && Date.now() - lastAt > 3000 && /\[power\] awake \(/.test(line)) resume();
  if (logReading && (m = line.match(/LOG START (\d+)/))) {
    logTotal = +m[1];
    logProgress();
    return;
  }
  if ((m = line.match(/BUS ([0-9A-Fa-f]{18,})\s*$/))) {
    const hex = m[1].toUpperCase();
    // The Bridge echoes what we type: our own frame coming back isn't news.
    if (hex === lastSent.hex && Date.now() - lastSent.at < 2000) return;
    frame(fromHex(hex), hex);
  } else if ((m = line.match(/BUS (OK|ERR|HELD)\b ?(.*)$/))) {
    busLine("note", "", "sent", m[1] === "OK" ? "frame sent on the cave network" : m[2] || m[1]);
  } else if (/^\s*\[\w+\]/.test(line)) {
    // "[line] EB-E380 #20 BATTERY, 22 bytes, -47.3 dBFS: ..." = how loud that unit arrives
    const lm = line.match(/^\s*\[line\] (\S+) #\d+ \w+, \d+ bytes, (-?[\d.]+) dBFS/);
    if (lm && heard.has(lm[1])) heard.get(lm[1]).db = parseFloat(lm[2]);
    addEvent(line.trim());
  }
}
function frame(f, hex) {
  const h = parseFrame(f);
  const raw = $("n-raw").checked ? `  [${hex}]` : "";
  if (!h.ok) return busLine("bad", h.id || "?", h.type || "?", `rejected: ${h.error}${raw}`);
  if (h.msg === MSG.LOG) {
    const e = decodeLog(h.payload);
    if (e && logReading) logReading.push(e), (logUnit = h.id), logProgress();
    return;
  }
  if (!mode) return;
  const local = h.id === localId || (mode === "demo" && h.id === "EB-3F2A");
  if (local) fitPage(h.dev);
  if (h.msg === MSG.LOOP) { // 10 a second: not on the bus console
    const r = decodeLoop(h.payload);
    if (local && r) {
      lastAt = Date.now();
      takeLoop(mode === "demo" ? sampleTimes(r) : r, h.dev);
      takePaths(r, h.dev);
    }
    return;
  }
  if (h.msg === MSG.CPU) {
    const c = decodeCpu(h.payload);
    if (local && c) drawCpu(c), takeJobsCpu(c);
    return busLine("mon", h.id, `${h.type} #${h.seq}`, describeFrame(h) + raw);
  }
  if (h.msg === MSG.POWER) {
    const p = decodePower(h.payload);
    if (local && p) takePower(p);
    return busLine("mon", h.id, `${h.type} #${h.seq}`, describeFrame(h) + raw);
  }
  if (h.msg === MSG.SLEEP) { // with every POWER: not on the bus console
    const r = decodeSleep(h.payload);
    if (local && r) takeSleep(r, h.dev);
    return;
  }
  if (h.msg === MSG.POWER_USE) { // once a second: not on the bus console
    const r = decodePowerUse(h.payload);
    if (local && r) takePowerUse(r);
    return;
  }
  if (h.msg === MSG.POWER_TREND) {
    const r = decodePowerTrend(h.payload);
    if (local && r) takePowerTrend(r);
    return;
  }
  // The cave line and the main loop, about once a second: not on the bus console.
  const TAKE = { [MSG.LINE]: [decodeLine, takeLine], [MSG.LINE_LOG]: [decodeLineLog, takeLineLog], [MSG.JOBS]: [decodeJobs, takeJobs], [MSG.JOB_SLOW]: [decodeJobSlow, takeJobSlow] }[h.msg];
  if (TAKE) {
    const r = TAKE[0](h.payload);
    if (local && r) TAKE[1](r);
    return;
  }
  if (h.msg === MSG.SLEEP_LOG) {
    const e = decodeSleepLog(h.payload);
    if (local && e) takeSleepLog(e);
    return busLine("mon", h.id, `${h.type} #${h.seq}`, describeFrame(h) + raw);
  }
  if (h.msg === MSG.STATUS) {
    const r = decodeStatus(h.payload, h);
    if (!r) return busLine("bad", h.id, h.type, "status too short" + raw);
    if (local) take(r);
    else {
      units.set(h.id, { rec: r, at: Date.now() });
      heardFrame(h);
    }
    busLine(local ? "mon" : "bus", h.id, `${h.type} #${h.seq}`, brief(r) + raw);
  } else {
    if (h.msg === MSG.BATTERY || h.msg === MSG.AUDIO || h.msg === MSG.HELLO || h.msg === MSG.TEXT || h.msg === MSG.RING) heardFrame(h);
    busLine("bus", h.id, `${h.type} #${h.seq}`, describeFrame(h) + raw);
  }
}
function take(r) {
  rec = r;
  lastAt = Date.now();
  units.set(r.id, { rec: r, at: lastAt });
  $("m-stale").textContent = "";
  feedMeters(r);
  takeCell(r.bat);
  render(r); // its card on the Cave Network tab follows once a second
  mapVoice(r, mapOthers());
  drawMap(mapState());
}

// ---------------------------------------------------------------- start / stop
function showLive(on) {
  each("connect").forEach((e) => (e.hidden = on));
  each("live").forEach((e) => (e.hidden = !on));
  each("sample").forEach((e) => (e.hidden = mode !== "demo"));
  each("stop").forEach((e) => (e.hidden = mode !== "demo")); // a unit has Disconnect at the top
}
const wanted = () => tab in LIVE;
// Asleep or about to be. Anything sent then wakes it for minutes, and the first characters are
// lost: "mon off" arrived as "off" (Sam, 2026-12-28). So the page waits until something else wakes it.
const dozing = (p = power) => ["asleep", "ready", "listening"].includes(p?.state);
// The live view stops on tabs without one, and the audio reports are for the two audio tabs alone.
async function followTab() {
  if (dozing()) {
    if (onAudio()) for (const id of ["a-msg", "f-msg"]) msg($(id), "It's asleep and the audio is stopped, so what's below is from before. This goes on when it wakes: press Talk on it.", "note");
    return;
  }
  if (!wanted()) await stopLive();
  else await loopLive(api.current()?.link, onAudio());
}

async function startLive() {
  const cur = api.current();
  if (!cur || mode === "live") return;
  stopDemo();
  const { link } = cur;
  mode = "live";
  power = null;
  drawPower();
  clearSleep();
  clearPower();
  clearCave();
  clearJobs();
  clearPaths();
  for (const el of startMsgs()) msg(el, "Starting the live view…");
  try {
    const ask = async () => (await link.send("mon on\r"), await link.waitFor(/MONITOR on.*?unit (\S+)(?: name (.*?))?\s*$/, 2500));
    const r = await ask().catch(ask); // twice: if it was asleep, the first one only woke it
    localId = r[1];
    fitPage(localId.startsWith("EP-") ? "EchoPhoneV2" : "");
    setLocalName(r[2] || "");
  } catch {
    mode = null;
    for (const el of startMsgs())
      msg(el, "This unit's firmware doesn't have the live view yet. Update it on the Update tab first, then come back.", "note");
    return;
  }
  for (const el of startMsgs()) msg(el, "");
  showLive(true);
  await sleepLive(link); // now, while it's awake: asking later could wake it
  await powerLive(link);
  await caveLive(link);
  await jobsLive(link);
  if (onAudio()) loopLive(link, true);
  pingStop();
  if (tab === "network") ping();
  drawBus();
  clearInterval(keepTimer);
  // Not while it sleeps or is about to: anything typed wakes it. It keeps streaming by itself then.
  keepTimer = setInterval(() => {
    if (!dozing()) api.current()?.link.send("mon on\r").catch(() => {});
  }, KEEPALIVE_MS);
}
// A unit that restarted has forgotten that we're watching.
let resumedAt = 0;
async function resume() {
  const link = api.current()?.link;
  if (!link || Date.now() - resumedAt < 5000) return;
  resumedAt = Date.now();
  pathsRestarted();
  try {
    await link.send("mon on\r");
    await link.waitFor(/MONITOR on/, 2500);
    await sleepLive(link);
    await powerLive(link);
    await caveLive(link);
    await jobsLive(link);
    if (!onAudio()) return;
    loopGone();
    await loopLive(link, true, true);
  } catch {}
}
async function stopLive() {
  clearInterval(keepTimer);
  keepTimer = null;
  if (mode === "live") {
    mode = null;
    pingStop();
    loopGone(); // `mon off` stops it too
    try { await api.current()?.link.send("mon off\r"); } catch {}
  }
}
async function stopAll() {
  await stopLive();
  stopDemo();
  mode = null;
  units.clear();
  heard.clear();
  clearMap();
  showLive(false);
}

// Unit name (Sam, 2026-12-18): saved on the unit itself (console `name`),
// set on the Settings tab, shown here in place of the ID and sent to the other units in its HELLO.
async function saveLabel(e) {
  e.preventDefault();
  const out = $("s-name").querySelector(".msg"), clean = $("s-name").querySelector("input").value.replace(/[^\x20-\x7e]/g, "").trim().slice(0, 20);
  const cur = api.current();
  if (!cur) return;
  try {
    await cur.link.send(clean ? `name set ${clean}\r` : "name clear\r");
    const r = await cur.link.waitFor(/^\s*NAME ?(.*?)\s*$|unknown command/, 3000);
    if (!/^\s*NAME/.test(r[0])) return msg(out, "This unit's firmware can't store a name yet: update it on the Update tab first.", "note");
    msg(out, "Saved on the unit.", "ok"); // onLine() took the name from the answer
  } catch {
    msg(out, "The unit didn't answer. Try again.", "bad");
  }
}
function drawName() {
  const input = $("s-name").querySelector("input");
  $("s-name").hidden = !api.current();
  if (document.activeElement !== input) input.value = localLabel;
}

// Disconnect at the top, or the end of the sample data: stop the live view, then
// close the port.
async function stopAndDisconnect() {
  const live = mode === "live";
  await stopAll();
  if (live || api.current() || document.body.classList.contains("v1phone")) await api.disconnect();
}

async function connectAndStart(msgEl) {
  if (!api.current()) {
    msg(msgEl, "");
    await api.connect();
    if (!api.current()) {
      msg(msgEl, "Not connected. The bar at the top says what went wrong.", "bad");
      return;
    }
  }
  if (wanted() && !mode) await startLive(); // connect() may have started it already
}

// Bus console: send a frame (hex) to the unit, which checks it and puts it
// out on the cave network unchanged.
async function sendFrame(e) {
  e.preventDefault();
  const hex = $("n-hex").value.replace(/\s+/g, "").toUpperCase();
  const f = fromHex(hex);
  const h = f && parseFrame(f);
  if (!h?.ok) return busLine("bad", "page", "send", `not sent: ${h ? h.error : "not hex"}`);
  if (mode !== "live") return busLine("note", "page", "send", "sample data: nothing to send to");
  lastSent = { hex, at: Date.now() };
  busLine("note", "page", "send", `${h.type} frame from ${h.id} → unit`);
  try {
    await api.current()?.link.send(`BUS ${hex}\r`);
  } catch {}
}

// ---------------------------------------------------------------- unit log
// `log dump` sends every entry as an Echo Bus MSG_LOG frame, then
// "LOG END <count> boot <current boot>" (src/telemetry/elog.cpp).
const CODE_NAMES = {
  0x0001: "Start", 0x0002: "Log cleared",
  0x0010: "Update written", 0x0011: "Update confirmed", 0x0012: "Update went back", 0x0013: "No voice prompts", 0x0014: "Voice prompts written", 0x0015: "Low memory", 0x0016: "Hardware ID",
  0x0100: "Ship mode", 0x0101: "Battery low", 0x0102: "Off while on USB", 0x0103: "Battery cut (power lost)", 0x0104: "Standby got stuck", 0x0105: "Not going to sleep",
  0x0200: "Codec set up again", 0x0201: "Codec gave up", 0x0202: "Audio trouble", 0x0203: "Audio clock wrong", 0x0204: "Codec clock changed",
  0x0300: "PTT stuck", 0x0301: "Radio send limit",
  0x0400: "Factory step", 0x0401: "Factory test passed", 0x0402: "Factory test FAILED", 0x0403: "Factory flash test",
};
let logReading = null, logData = null, clearArmed = 0, logUnit = null, logTotal = 0;
// Progress while the log comes in: "LOG START <n>" says how many (newer
// firmware); without it the bar just shows it's busy.
function logProgress() {
  const n = logReading?.length || 0, bar = $("l-bar");
  bar.classList.toggle("busy", !logTotal);
  bar.style.width = logTotal ? `${Math.min(100, (100 * n) / logTotal)}%` : "";
  $("l-progtxt").textContent = logTotal ? `${n} of ${logTotal} entries` : `${n} entries so far`;
}
async function readLog() {
  const lmsg = $("l-msg");
  if (!api.current()) {
    await api.connect();
    if (!api.current()) return msg(lmsg, "Not connected. The bar at the top says what went wrong.", "bad");
  }
  const { link, info } = api.current();
  $("l-read").disabled = true;
  logReading = [];
  logTotal = 0;
  $("l-prog").hidden = false;
  logProgress();
  msg(lmsg, "Reading the log…");
  try {
    await link.send("log dump\r");
    const m = await link.waitFor(/LOG END (\d+) boot (\d+)|no log partition|unknown command/, 180000);
    if (!m[1]) throw new Error(/partition/.test(m[0]) ? "this unit has the old flash layout: one Recovery install adds the log" : "this unit's firmware has no log yet: update it first");
    logData = { entries: logReading.slice(), boot: +m[2], id: logUnit || localId || info.device, at: new Date() };
    msg(lmsg, `${logData.entries.length} entries. This is start number ${logData.boot} of this unit.`, "ok");
    drawLog();
    $("l-save").disabled = $("l-clear").disabled = false;
  } catch (e) {
    msg(lmsg, "Couldn't read the log: " + e.message + ".", "bad");
  } finally {
    logReading = null;
    $("l-prog").hidden = true;
    $("l-read").disabled = false;
  }
}
function ago(e) {
  const back = logData.boot - e.boot;
  return back === 0 ? "this start" : back === 1 ? "last start" : `${back} starts ago`;
}
function details(e) {
  const p = e.p;
  switch (e.code) {
    case 0x0001: return `reset reason ${p[0]}` + (p[1] ? `, woken by ${p[1]}` : "");
    case 0x0002: return `${p[0]} entries erased`;
    case 0x0010: return `${(p[0] / 1024).toFixed(0)} KB`;
    case 0x0015: return `${Math.floor(p[0] / 1024)} KB free at the lowest, ${Math.floor(p[1] / 1024)} KB when it was noticed, biggest piece ${Math.floor(p[2] / 1024)} KB`;
    case 0x0016: return p[0] ? `serial ${sn({ EB: "bridge", EP: "phone" }[localId?.slice(0, 2)], p[0])}` : "";
    case 0x0100: return ["", "power button", "idle on battery", "battery critical", "USB unplugged while off"][p[0]] || "";
    case 0x0101: return `${p[0]} %, ${(p[1] / 1000).toFixed(2)} V`;
    case 0x0105: return `unused for ${p[0]} min`;
    case 0x0104: return `slept ${p[1]} s first, ${p[0]} time${p[0] === 1 ? "" : "s"} since the start`;
    case 0x0200: return `codec ${String.fromCharCode(p[0])}, ${p[1] ? "fine after" : "still bad"}`;
    case 0x0201: return `codec ${String.fromCharCode(p[0])}`;
    case 0x0202: return `${p[0] < 0 ? `${-p[0]} extra blocks (window spanned a restart)` : `${p[0]} blocks missed`}, ${p[1]} read errors, ${p[2]} late, ${p[3]} overloaded, worst load ${p[4]} %`;
    case 0x0400: return `step ${p[0]} ${["passed", "FAILED", "skipped"][p[1]] || ""}` + (p.slice(2).some((x) => x) ? `, readings ${p.slice(2).map((x) => (x / 10).toFixed(1)).join(" / ")}` : "");
    case 0x0401: return `${p[0]} steps passed` + (p[1] ? `, ${p[1]} skipped` : "");
    case 0x0402: return `${p[0]} of ${p[2]} failed (steps ${[...Array(31).keys()].filter((n) => (p[3] >>> n) & 1).join(", ")})` + (p[1] ? `, ${p[1]} skipped` : "");
    case 0x0403: return `start ${p[0]}, room for ${p[1]} entries`;
    default: return p.some((x) => x) ? p.join(", ") : "";
  }
}
function drawLog() {
  const rows = logData.entries.slice().reverse();
  $("l-table").innerHTML = rows.length
    ? `<tr><th>#</th><th>When</th><th>Level</th><th>What</th><th>Details</th></tr>` +
      rows
        .map((e) => `<tr><td>${e.seq}</td><td>${esc(ago(e))}<small>${(e.ms / 1000).toFixed(1)} s after start${e.utc ? " · " + esc(new Date(e.utc * 1000).toLocaleString()) : ""}</small></td>
          <td><span class="lv ${e.level}">${e.level}</span></td><td>${esc(CODE_NAMES[e.code] || "Code " + e.code.toString(16).padStart(4, "0"))}<small>${esc(e.text)}</small></td><td>${esc(details(e))}</td></tr>`)
        .join("")
    : `<tr><td class="empty">The log is empty.</td></tr>`;
}
function saveLog() {
  if (!logData) return;
  const lines = logData.entries.map((e) =>
    [e.seq, `boot ${e.boot} (${ago(e)})`, `${(e.ms / 1000).toFixed(1)} s`, e.utc ? new Date(e.utc * 1000).toISOString() : "-", e.level, "0x" + e.code.toString(16).padStart(4, "0"), CODE_NAMES[e.code] || "", e.text, e.p.join(" ")].join("\t"));
  save(`echo-log-${logData.id}-${stamp()}.txt`, `Echo unit ${logData.id}, read ${logData.at.toISOString()}, current start ${logData.boot}\n` + lines.join("\n") + "\n");
}
async function clearLog() {
  const b = $("l-clear");
  if (Date.now() - clearArmed > 5000) {
    clearArmed = Date.now();
    b.textContent = "Erase it? Click again";
    setTimeout(() => { if (Date.now() - clearArmed >= 5000) b.textContent = "Clear log"; }, 5100);
    return;
  }
  clearArmed = 0;
  b.textContent = "Clear log";
  const cur = api.current();
  if (!cur) return msg($("l-msg"), "Not connected.", "bad");
  msg($("l-msg"), "Clearing (a couple of seconds)…");
  try {
    await cur.link.send("clearlog\r");
    await cur.link.waitFor(/LOG CLEARED/, 15000);
    await readLog();
  } catch (e) {
    msg($("l-msg"), "Couldn't clear the log: " + e.message + ".", "bad");
  }
}

// Settings tab (Sam, 2026-12-20): values the user picks, saved on the unit
// (console `user`, reply "USER sidetone=on sidetonedb=-6.0 quiet=60 sleep=180 phoneawake=off quietclock=40 lights=original levelcolors=off faultsound=on").
const USER_RE = /^\s*USER (.*)$|unknown command/;
// Quiet and sleep times, seconds (Sam, 2026-12-27: a logarithmic scale). Each
// slider steps through round times that grow by about the same factor. The unit
// keeps the limits too (powerstate::fit() in src/app/power_state.h).
const QUIET_S = [15, 20, 30, 45, 60, 90, 120, 180, 240, 300];
const SLEEP_S = [45, 60, 90, 120, 180, 240, 300, 420, 600, 900, 1200, 1800, 2700, 3600, 5400, 7200, 10800, 14400, 21600, 28800];
const SLEEP_GAP_S = 30;
const nearest = (list, s) => list.reduce((best, x, i) => (Math.abs(Math.log(x / s)) < Math.abs(Math.log(list[best] / s)) ? i : best), 0);
function showTimes(quiet, sleep) {
  for (const [id, list, s] of [["s-quiet", QUIET_S, quiet], ["s-sleep", SLEEP_S, sleep]]) {
    $(id).max = list.length - 1;
    $(id).value = nearest(list, s);
    $(id).setAttribute("aria-valuetext", dur(s));
    $(id + "v").textContent = dur(s);
  }
  $("s-sbnote").textContent = sleep >= 28800 ? "After 8 h unused on battery the unit switches itself off, so at 8 h it goes from quiet straight to off." : "";
}
// The slider being moved keeps its place, the other one makes room.
function moveTimes(moved) {
  let q = QUIET_S[$("s-quiet").value], s = SLEEP_S[$("s-sleep").value];
  if (s < q + SLEEP_GAP_S) {
    if (moved === "s-quiet") s = SLEEP_S.find((x) => x >= q + SLEEP_GAP_S);
    else q = QUIET_S.findLast((x) => x + SLEEP_GAP_S <= s);
  }
  showTimes(q, s);
  return `standby ${q} ${s}`;
}
// In volts on the line, from a bench measurement (docs/spec.md: -6 dBFS = 2.2 Vpp).
function showCave() {
  const v = +$("s-cv-db").value;
  $("s-cv-dbv").textContent = `−${-v} dB`;
  $("s-cv-n").textContent = `Starts at −12 dB. Speech peaks at about ${(4.4 * 10 ** (v / 20)).toFixed(1)} V peak to peak on the line now.`;
}
function showUser(line) {
  const kv = Object.fromEntries(line.trim().split(/\s+/).map((p) => p.split("=")));
  $("s-st-on").checked = kv.sidetone === "on";
  $("s-st-db").value = Math.round(parseFloat(kv.sidetonedb));
  $("s-st-db").disabled = kv.sidetone !== "on";
  $("s-st-dbv").textContent = `${Math.round(parseFloat(kv.sidetonedb))} dB`;
  $("s-cv").hidden = !kv.cavedb; // older firmware: fixed at -6
  if (kv.cavedb) $("s-cv-db").value = Math.round(parseFloat(kv.cavedb)), showCave();
  $("s-sb").hidden = !kv.sleep; // older firmware: fixed at 15 s and 30 s
  if (kv.sleep) showTimes(+kv.quiet, +kv.sleep);
  $("s-ph").hidden = !kv.phoneawake; // older firmware: a cell phone always keeps it awake
  $("s-ph-on").checked = kv.phoneawake === "on";
  $("s-qc").hidden = !kv.quietclock; // older firmware: 80 or 160 MHz
  $("s-qc-on").checked = kv.quietclock === "40";
  $("s-li").hidden = !kv.lights; // older firmware: only the levels
  for (const r of document.getElementsByName("s-li")) r.checked = r.value === kv.lights;
  $("s-lc").hidden = !kv.levelcolors;
  $("s-lc-on").checked = kv.levelcolors === "on";
  $("s-lc-on").disabled = ["original", "levels"].includes(kv.lights); // they have their own colors
  $("s-fs").hidden = !kv.faultsound;
  $("s-fs-on").checked = kv.faultsound === "on";
  $("s-form").hidden = false;
}
async function userCmd(cmd, note) {
  const cur = api.current();
  if (!cur) {
    $("s-form").hidden = true;
    return msg($("s-msg"), "Connect a unit to see and change its settings.", "note");
  }
  try {
    await cur.link.send(`user${cmd ? " " + cmd : ""}\r`);
    const r = await cur.link.waitFor(USER_RE, 3000);
    if (!r[1]) {
      $("s-form").hidden = true;
      return msg($("s-msg"), "This unit's firmware doesn't have saved settings yet. Update it on the Update tab first.", "note");
    }
    showUser(r[1]);
    msg($("s-msg"), note || "", note ? "ok" : "");
  } catch {
    msg($("s-msg"), "The unit didn't answer. Try again.", "bad");
  }
}
function loadSettings() {
  msg($("s-name").querySelector(".msg"), "");
  drawName();
  return userCmd("", "");
}

// Called by flasher.js.
export function initMonitor(hooks) {
  api = hooks;
  initTests(hooks);
  initBoards(hooks);
  initLoop();
  initPaths(() => (mode === "demo" ? null : api.current()?.link), () => dozing());
  initSleep(hooks);
  initPower(hooks);
  initCave(hooks);
  initJobs();
  initTranscript({ ...hooks, nameOf, localName: () => localLabel });
  initTerminal(hooks, (text) => save(`echo-terminal-${stamp()}.txt`, text));
  for (const t of TABS) $("t-" + t).addEventListener("click", () => selectTab(t));
  $("t-debug").addEventListener("click", openDebug);
  for (const b of document.querySelectorAll("#p-home [data-tab]"))
    b.addEventListener("click", () => (selectTab(b.dataset.tab), $("t-" + b.dataset.tab).focus()));
  $("l-read").addEventListener("click", readLog);
  $("l-save").addEventListener("click", saveLog);
  $("l-clear").addEventListener("click", clearLog);
  each("demo").forEach((e) => e.addEventListener("click", startDemo));
  each("stop").forEach((e) => e.addEventListener("click", stopAndDisconnect));
  $("s-name").addEventListener("submit", saveLabel);
  $("s-st-on").addEventListener("change", (e) => userCmd(`sidetone ${e.target.checked ? "on" : "off"}`, "Saved on the unit."));
  $("s-st-db").addEventListener("input", (e) => ($("s-st-dbv").textContent = `${e.target.value} dB`));
  $("s-st-db").addEventListener("change", (e) => userCmd(`sidetonedb ${e.target.value}`, "Saved on the unit."));
  $("s-ph-on").addEventListener("change", (e) => userCmd(`phoneawake ${e.target.checked ? "on" : "off"}`, "Saved on the unit."));
  initLights($("s-lights"), () => $("s-lc-on").checked);
  for (const r of document.getElementsByName("s-li")) r.addEventListener("change", () => userCmd(`lights ${r.value}`, "Saved on the unit."));
  $("s-lc-on").addEventListener("change", (e) => userCmd(`levelcolors ${e.target.checked ? "on" : "off"}`, "Saved on the unit."));
  $("s-fs-on").addEventListener("change", (e) => userCmd(`faultsound ${e.target.checked ? "on" : "off"}`, "Saved on the unit."));
  $("s-qc-on").addEventListener("change", (e) => userCmd(`quietclock ${e.target.checked ? 40 : 80}`, "Saved on the unit."));
  $("s-cv-db").addEventListener("input", showCave);
  $("s-cv-db").addEventListener("change", (e) => userCmd(`cavedb ${e.target.value}`, "Saved on the unit."));
  for (const id of ["s-quiet", "s-sleep"]) {
    $(id).addEventListener("input", () => moveTimes(id));
    $(id).addEventListener("change", () => userCmd(moveTimes(id), "Saved on the unit."));
  }
  $("s-reset").addEventListener("click", () => userCmd("reset", "Back to the defaults."));
  $("m-filter").addEventListener("input", drawEvents);
  $("m-clear").addEventListener("click", () => ((events.length = 0), drawEvents()));
  $("m-save").addEventListener("click", () => save(`echo-events-${rec?.id || "unit"}-${stamp()}.txt`, events.map((e) => `${e.at.toISOString()}  ${e.line}`).join("\n") + "\n"));
  $("n-filter").addEventListener("input", drawBus);
  $("n-status").addEventListener("change", drawBus);
  $("n-raw").addEventListener("change", drawBus);
  $("n-ping").addEventListener("click", () => ping(true));
  addEventListener("resize", () => drawMap(mapState()));
  $("n-send").addEventListener("submit", sendFrame);
  $("n-clear").addEventListener("click", () => ((bus.length = 0), drawBus()));
  $("n-save").addEventListener("click", () => save(`echo-bus-${stamp()}.txt`, bus.map((b) => `${b.at.toISOString()}  ${b.id}  ${b.type}  ${b.body}`).join("\n") + "\n"));
  clearInterval(staleTimer);
  staleTimer = setInterval(() => {
    // Asleep it reports every 3 s, and nothing for up to 5 s while getting ready.
    const late = power?.state === "asleep" || power?.state === "ready" ? 10000 : STALE_MS;
    if (mode === "live" && lastAt && Date.now() - lastAt > late)
      staleMsgs().forEach((e) => (e.textContent = `No update for ${Math.round((Date.now() - lastAt) / 1000)} s: the unit may be in standby (it sleeps when idle on battery). Press a button on it to wake it.`));
    if (mode === "live" && lastAt && Date.now() - lastAt > 3000 && late === STALE_MS) resume();
    pingLate();
    drawCards();
    drawMap(mapState());
  }, 1000);
  requestAnimationFrame(animate);
  const asked = location.hash.slice(1).replace(/^map$/, "network"); // a link to a tab; the map had its own
  if (/[?&]demo\b/.test(location.search)) {
    selectTab(asked in LIVE ? asked : "monitor");
    startDemo();
  } else if (TABS.includes(asked)) selectTab(asked);
  const stopForUpdate = async () => (await stopTranscript(true), await stopLive());
  return { fitV1, unitSeen, onLine, onConnected, onDisconnected, stopForUpdate, disconnectAll: stopAndDisconnect };
}

// An Echo Phone V1 is connected, or gone again. It can't show what it does: the page then only has
// the tabs that work with it (class nov1 in index.html).
function fitV1(on, serial) {
  const b = document.body.classList;
  if (on && !b.contains("v1phone")) {
    if (mode === "demo") stopDemo(), showLive(false);
    if ($("t-" + tab).classList.contains("nov1")) selectTab("home");
  }
  b.toggle("v1phone", on);
  b.toggle("v1serial", on && serial);
}

// Debug opens the one of its tabs that was open last. With a V1 only some of them are there.
const isDebug = (t) => $("debugtabs").contains($("t-" + t));
let lastDebug = "monitor";
function openDebug() {
  const gone = (t) => document.body.classList.contains("v1phone") && $("t-" + t).classList.contains("nov1");
  if (!isDebug(tab)) selectTab(gone(lastDebug) ? TABS.find((t) => isDebug(t) && !gone(t)) : lastDebug);
}

async function selectTab(t) {
  if (t === tab) return;
  tab = t;
  if (isDebug(t)) lastDebug = t;
  $("debugtabs").hidden = !isDebug(t);
  $("t-debug").setAttribute("aria-selected", String(isDebug(t)));
  for (const x of TABS) {
    $("t-" + x).setAttribute("aria-selected", String(x === t));
    $("p-" + x).hidden = x !== t;
  }
  document.querySelector("main").classList.toggle("wide", WIDE.includes(t));
  if (mode === "live" && api.current()) {
    followTab();
    if (t === "network") ping();
  } else if (wanted() && !mode && api.current()) await startLive();
  if (t === "settings") loadSettings();
  if (t === "sleep") drawSleep();
  if (t === "power") drawPowerTab();
  if (t === "line") drawCave();
  if (t === "loop") drawJobs();
  if (t === "network") drawCards(), drawMap(mapState());
  if (t === "terminal") drawTerminal(), $("k-in").focus();
  if (t === "hwid") boardsShown();
}
function onConnected() {
  terminalConnected(true);
  if (mode === "demo") { // a real unit: nothing made up stays on the page
    stopDemo();
    showLive(false);
    if (nameHeard != null) setLocalName(nameHeard);
  }
  nameHeard = null;
  if (wanted() && !mode) startLive();
  if (tab === "settings") loadSettings();
}
function onDisconnected() {
  boardGone();
  terminalConnected(false);
  localId = null; // the next unit on the cable may be another one
  clearInterval(keepTimer);
  loopGone();
  stopTranscript(true);
  if (tab === "settings") loadSettings();
  if (mode === "live") {
    mode = null;
    pingStop();
    showLive(false);
    msg($("m-msg"), "The unit was unplugged or disconnected.", "note");
  }
}

// ---------------------------------------------------------------- sample data
// A made-up Echo Bridge going through a ring, a PTT exchange, a radio call
// and a cell call, plus three other units, an Echo Phone V1 and a legacy phone "on the
// line". The others send what real ones do, when they do, so the Cave Network tab's
// map, units and messages tell one story (Sam, 2026-12-31): all three check in at the
// start, then STATUS every 30 s and BATTERY every minute, AUDIO only while they talk,
// RING around a ring. Each of them has its turn to talk.
function startDemo() {
  stopLive();
  stopDemo();
  mode = "demo";
  power = null;
  units.clear();
  heard.clear();
  clearMap();
  heardLegacy(40000); // on the Map from the start; it talks once a minute
  events.length = 0;
  bus.length = 0;
  meterKeys = "";
  localId = "EB-3F2A";
  pingStop();
  showLive(true);
  clearSleep(true);
  clearPower(true);
  clearCave(true);
  clearJobs(true);
  clearPaths();
  startLoopDemo(sampleLine);
  let t0 = performance.now(), step = 0, lastPhase = "";
  const others = [
    { id: "EP-51C0", dev: "EchoPhoneV2", db: -44, pct: 64, name: "Main shaft" },
    { id: "EP-7A12", dev: "EchoPhoneV2", db: -52, pct: 38 },
    { id: "EB-90D4", dev: "EchoBridgeV2", db: -63, pct: 91 },
  ];
  const v1 = { id: "EP1-C4B6", dev: "EchoPhoneV1", db: -49, pct: 72, name: "PH007", fw: "1.2.0" }; // HELLO, RING before and after it rings, AUDIO when it starts and stops talking, then BATTERY
  const zz = sleepSample();
  const ww = powerSample((msg, p) => sampleLine("BUS " + toHex(encodeFrame(msg, p, "EB-3F2A", "EchoBridgeV2", 0))));
  const ff = (msg, p) => sampleLine("BUS " + toHex(encodeFrame(msg, p, "EB-3F2A", "EchoBridgeV2", 0)));
  const cc = caveSample(ff), jj = jobsSample(ff);
  const noise = (db, j = 3) => Math.round(db + (Math.random() - 0.5) * j * 2);
  // A message from another unit, and how loud it arrived.
  const from = (o, type, p) => {
    o.seq = ((o.seq ?? 40) + 1) & 255;
    sampleLine("BUS " + toHex(typeof p === "function" ? p(o.seq) : encodeFrame(type, p, o.id, o.dev, o.seq)));
    sampleLine(`[line] ${o.id} #${o.seq} ${Object.keys(MSG).find((k) => MSG[k] === type)}, ${typeof p === "function" ? 49 : 9 + p.length} bytes, ${(o.db + Math.random() * 2).toFixed(1)} dBFS: sample`);
  };
  const hello = (o) => { // as decodeHello() reads it
    const p = new Uint8Array(49), v = new DataView(p.buffer), put = (at, s) => [...s].forEach((c, i) => (p[at + i] = c.charCodeAt(0)));
    p[0] = 1;
    put(5, o.fw || "2.0.0");
    v.setUint32(25, Math.floor(Date.now() / 1000) - 5 * 86400, true);
    put(29, o.name || "");
    return p;
  };
  let lastS = -1;
  const comes = (s, at, every) => Math.floor((s - at) / every) > Math.floor((lastS - at) / every); // once each time
  // AUDIO as the units send it: talk 1 = its own Talk button, 4 = it hears the cave line.
  const audioFrom = (o, talk) => {
    const own = talk & 1, cav = talk & 4, ap = new Uint8Array(15);
    if (o === v1) return from(o, MSG.AUDIO, new Uint8Array([own && 0x12, 0xc4, 0xa0 | own, 0xa0, ...Array(10).fill(0x80), 0x66]));
    ap[0] = own ? 2 | 16 : cav ? 1 | 32 : 0; // its mic in, cave line out; or cave line in, speaker out
    ap[2] = talk;
    [cav ? -24 : -70, -128, own ? -22 : -60, -128, -128].forEach((d, k) => (ap[4 + k] = d & 255));
    [own ? -14 : -128, -128, cav ? -14 : -99, -128, -128].forEach((d, k) => (ap[9 + k] = d & 255));
    ap[14] = (5 << 4) | 5;
    from(o, MSG.AUDIO, ap);
  };
  let talker = null; // the other unit that's talking; the rest of what the cave says is a legacy phone
  demoTimer = setInterval(() => {
    const s = (performance.now() - t0) / 1000, cyc = s % 60;
    const phase = cyc < 6 ? "idle" : cyc < 12 ? "ringin" : cyc < 20 ? "ptt" : cyc < 28 ? "cave" : cyc < 36 ? "radio" : cyc < 46 ? "call" : cyc < 51 ? "idle2" : cyc < 53 ? "ready" : "asleep";
    if (phase !== lastPhase) {
      const ev = {
        idle: ["[power] awake (button)"],
        ringin: ["[ring] incoming started", "[app] ring in: start (headset 0, radio 1, cell 0)"],
        ptt: ["[ring] incoming ended", "[app] PTT talk (internal mic)", "[radio] keyed"],
        cave: ["[app] PTT release (internal mic)", "[radio] unkeyed", "[cave] phones on the line (voice, echo -31.8 dB)"],
        radio: ["[radio] receiving"],
        call: ["[app] phone plugged in", "[cell] call up: bridging phone <-> cave line"],
        idle2: ["[cell] call ended", "[app] phone unplugged", "[power] quiet: amps off, LEDs dim, CPU 160 MHz"],
        ready: ["[power] standby: light sleep"],
        asleep: [],
      }[phase];
      for (const e of ev) addEvent(e);
      // Main shaft, the V1 phone and the legacy phone take turns to ring. The first two announce it.
      const rings = [others[0], v1][Math.floor((s % 180) / 60)];
      if (rings && phase === "ringin") from(rings, MSG.RING, new Uint8Array([0x88, 0x13]));
      if (rings && phase === "ptt") from(rings, MSG.RING, new Uint8Array(2));
      lastPhase = phase;
    }
    const pow = {
      idle: ["awake", "button", 15 - cyc], ringin: ["awake", "ring alert"], ptt: ["awake", "PTT"], cave: ["awake", "audio level", 15],
      radio: ["awake", "audio level", 15], call: ["awake", "call"], idle2: ["quiet", "", 51 - cyc], ready: ["ready", ""], asleep: ["asleep", ""],
    }[phase];
    if (step % 4 === 0 || power?.state !== pow[0])
      sampleLine("BUS " + toHex(encodeFrame(MSG.POWER, encodePower({ state: pow[0], why: pow[1], nextS: pow[2], woke: s > 60 ? "button" : "", onBattery: true, standbyOn: true }), "EB-3F2A", "EchoBridgeV2", step)));
    if (step % 4 === 0) ww(phase);
    cc(phase, s, step);
    if (step % 4 === 0) jj(phase, s);
    if (step % 4 === 0 || phase !== zz.phase) zz.play(phase, cyc, s);
    if (phase === "asleep" && step % 12) return void step++; // it reports on each blink
    const talk = { ptt: phase === "ptt" ? 1 : 0, hs: 0, cave: phase === "cave" || (phase === "call" && cyc % 6 < 3) ? 1 : 0, radio: phase === "radio" ? 1 : 0, call: phase === "call" ? 1 : 0 };
    const r = {
      id: "EB-3F2A", dev: "EchoBridgeV2", t: Math.round(s * 1000) + 3600000, utc: Math.floor(Date.now() / 1000),
      bat: { in: 1, pct: 78, mv: 3921, ma: phase === "asleep" ? -11 : phase.startsWith("idle") ? -96 : -212, chg: "battery" },
      pwr: ["idle2", "ready", "asleep"].includes(phase) ? "quiet" : "active", line: "phones", ring: phase === "ringin" ? "in" : "",
      talk,
      in: {
        cave: talk.cave ? noise(-24, 6) : phase === "ringin" ? -8 : noise(-62),
        hsmic: -99,
        mic: talk.ptt ? noise(-22, 6) : noise(-58),
        radio: talk.radio ? noise(-30, 6) : -99,
        cell: talk.call && !talk.cave ? noise(-20, 6) : -99,
      },
      out: {
        cave: talk.ptt || talk.radio || (talk.call && !talk.cave) ? noise(-14, 4) : -99,
        radio: talk.ptt || talk.cave ? noise(-16, 4) : -99,
        hs: -99,
        spk: talk.cave || talk.radio || talk.call || phase === "ringin" ? noise(-12, 4) : -99,
        cell: talk.call && talk.cave ? noise(-16, 4) : -99,
      },
      alc: { cave: 6.5 + Math.sin(s / 3), hsmic: 0, mic: talk.ptt ? 3.2 : 8.0, radio: 9.5 },
      erle: { spk: 21.4 + Math.sin(s) * 1.5, line: 18.2, hs: null },
      vol: [5, 5],
      plug: { hs: 0, radio: 1, keyed: talk.ptt || talk.cave ? 1 : 0, phone: phase === "call" ? 1 : 0, usb: phase === "call" ? 1 : 0 },
      cpu: talk.call ? 41 : 27,
    };
    // Same path as a real unit: encode to an Echo Bus frame, then decode.
    sampleLine("BUS " + toHex(encodeStatus(r, step)));
    if (step % 4 === 0) {
      const busy = talk.call ? 1.4 : 1;
      const j = (v) => Math.max(0, v * busy + (Math.random() - 0.5) * v * 0.2);
      const tasks = [
        { name: "IDLE0", load: 0, core: 0, stack: 620 }, { name: "IDLE1", load: 0, core: 1, stack: 640 },
        { name: "audio", load: j(29), core: 1, stack: 1180 }, { name: "spkaec", load: j(17), core: 0, stack: 1460 },
        { name: "loopTask", load: j(4.5), core: 1, stack: 5120 }, { name: "TinyUSB", load: talk.call ? 3.1 : 0.4, core: 0, stack: 2210 },
        { name: "esp_timer", load: j(0.6), core: 0, stack: 2700 }, { name: "ipc0", load: 0, core: 0, stack: 600 }, { name: "ipc1", load: 0, core: 1, stack: 600 },
      ];
      const c0 = tasks.filter((t) => t.core === 0 && !t.name.startsWith("IDLE")).reduce((a, t) => a + t.load, 0);
      const c1 = tasks.filter((t) => t.core === 1 && !t.name.startsWith("IDLE")).reduce((a, t) => a + t.load, 0);
      tasks[0].load = 100 - c0;
      tasks[1].load = 100 - c1;
      tasks.sort((a, b) => b.load - a.load);
      sampleLine("BUS " + toHex(encodeFrame(MSG.CPU, encodeCpu({ perTask: true, cores: [c0, c1], audioAvg: tasks.find((t) => t.name === "audio").load + 6, audioWorst: talk.call ? 52 : 41, windowMs: 1000, tasks }), "EB-3F2A", "EchoBridgeV2", step / 4)));
    }
    const says = phase === "cave" && cyc < 22.5 ? (s % 120 < 60 ? others[0] : v1) : phase === "call" && talk.cave ? others[cyc < 40 ? 1 : 2] : null;
    if (says !== talker || (says && says !== v1 && step % 8 === 4)) audioFrom(says || talker, says ? 1 : 0);
    const was = talker;
    talker = says;
    const battery = (o) => {
      const bp = new Uint8Array(13), bv = new DataView(bp.buffer);
      bv.setInt8(0, o.pct);
      bv.setUint16(1, 3600 + o.pct * 6, true);
      bv.setInt16(3, o === v1 ? -32768 : -120, true);
      bp[5] = 1 | 128 | (o.pct < 20 ? 16 : 0);
      bv.setInt8(6, o === v1 ? -128 : 14);
      bv.setUint16(9, o === v1 ? 0xffff : Math.round(o.pct * 34.5), true);
      bv.setUint16(11, o === v1 ? 0xffff : 3450, true);
      from(o, MSG.BATTERY, bp);
    };
    if (was === v1 && !says) battery(v1);
    if (comes(s, 0.6, 600)) battery(v1), from(v1, MSG.HELLO, hello(v1));
    others.forEach((o, i) => {
      if (comes(s, 0.3 + i, 30)) {
        const b = {
          id: o.id, dev: o.dev, t: r.t - 500000, utc: r.utc, line: "phones", pwr: phase === "idle" ? "quiet" : "active", ring: "",
          bat: { in: 1, pct: o.pct, mv: 3600 + o.pct * 6, ma: -120, chg: "battery" }, talk: { ptt: 0, cave: talk.radio },
          in: { cave: talk.radio ? -26 : -70 }, out: { spk: talk.radio ? -14 : -99 }, alc: { cave: 5 }, erle: { spk: 20 }, vol: [5, 5], plug: { hs: 0 }, cpu: 24,
          beam: o.dev === "EchoPhoneV2" ? { on: 1, az: 90, spread: 1.6, sw: 3 } : undefined,
        };
        from(o, MSG.STATUS, (seq) => encodeStatus(b, seq));
      }
      if (comes(s, 0.8 + i, 600)) from(o, MSG.HELLO, hello(o));
      if (comes(s, 3.5 + i / 2, 60)) battery(o);
    });
    lastS = s;
    step++;
  }, 250);
}
// The Sleep tab's part of it: a made-up night of 3 hours on a line with a hum
// that keeps waking it, then the same minute over and over.
function sleepSample() {
  const T0 = 3 * 3600000, send = (msg, p) => sampleLine("BUS " + toHex(encodeFrame(msg, p, "EB-3F2A", "EchoBridgeV2", 0)));
  const night = [
    [4, 41.5, "ring"], [48, 22, "cave voice", "false"], [70.3, 3.2, "cave voice", "false"], [73.8, 0.6, "cave voice", "false"], [74.7, 1.9, "cave voice", "false"],
    [78, 0, "cave voice (VAD)", "", 6], [82, 26, "cave voice", "real", "audio level"], [111, 9, "button"], [122, 14, "radio voice", "real", "audio level"], [140, 0, "phone", "", 1], [143, 31, "button"],
  ];
  const log = night.map(([at, min, why, voice, x], i) => ({
    n: i + 1, atMs: at * 60000 + 7000 * i, ms: min ? Math.round(min * 60000) : x > 1 ? (x - 1) * 32000 : 0, times: min ? 1 : x, kind: min ? "woke" : "failed", voice,
    then: min ? x : "", why, pct: 98, starts: why === "phone" ? 0 : why.includes("VAD") ? 2 : 1, before: why === "phone" ? null : why.includes("VAD") ? -47 : -68, after: why === "phone" ? null : why.includes("VAD") ? -46 : -70,
  }));
  // The first few are from before a restart, back from the unit's flash.
  for (const e of log.slice(0, 3)) Object.assign(e, { old: true, utc: Math.floor((Date.now() - T0 + e.atMs) / 1000) - 1800 });
  let sent = false;
  const z = {
    phase: "",
    play(phase, cyc, s) {
      const nowMs = T0 + Math.round(s * 1000), last = log.at(-1);
      if (phase !== z.phase && last.kind === "asleep") {
        Object.assign(last, { kind: "woke", ms: nowMs - last.atMs, why: "button", pct: 96 });
        if (sent) send(MSG.SLEEP_LOG, encodeSleepLog(last));
      } else if (phase === "asleep" && last.kind !== "asleep") {
        log.push({ n: last.n + 1, atMs: nowMs, kind: "asleep", starts: 1, before: -69, after: -71 });
        if (sent) send(MSG.SLEEP_LOG, encodeSleepLog(log.at(-1)));
      }
      z.phase = phase;
      const now = { pin: {} };
      if (phase === "ringin") now.ringAlert = now.ringingIn = now.pin.ring = true;
      if (phase === "ptt") now.talking = now.radioKeyed = true;
      if (phase === "cave") now.radioKeyed = true;
      if (phase === "call") now.call = now.phoneIn = now.pin.phone = true;
      const seen = { ...now, lineCheck: phase === "idle2" && cyc < 47.3 };
      const heard = phase === "cave" || phase === "radio" ? 0 : phase === "call" ? null : cyc >= 46 ? (cyc - 46) * 1000 : (cyc + 14) * 1000;
      send(MSG.SLEEP, encodeSleep({
        nowMs, now, seen, unusedMs: phase === "idle" ? cyc * 1000 : ["idle2", "ready", "asleep"].includes(phase) ? Math.round((cyc - 21) * 1000) : 0,
        soundMs: Math.round(heard ?? (cyc - 36) * 1000), noteMs: Math.round(phase === "idle" ? cyc * 1000 : phase === "ringin" ? (cyc - 6) * 1000 : phase === "ptt" ? 0 : (cyc - 20) * 1000),
        noteWhy: phase === "idle" ? "input 14 on" : phase === "ringin" ? "ring" : "input 15 off", held: phase === "idle2" ? "-" : "not quiet",
        quietMs: 15000, sleepMs: 30000, fast: true, vadDb: -12, pulses: 3, stuck: 0,
      }));
      if (!sent) for (const e of log) send(MSG.SLEEP_LOG, encodeSleepLog(e));
      sent = true;
    },
  };
  return z;
}
function stopDemo() {
  clearInterval(demoTimer);
  demoTimer = null;
  stopLoopDemo();
  if (mode === "demo") {
    mode = null;
    rec = power = localId = null;
    units.clear();
    heard.clear();
    events.length = bus.length = 0;
    clearMap();
    drawPower();
    drawEvents();
    drawBus();
    $("n-cards").innerHTML = "";
    drawCards();
    clearSleep();
    clearPower();
    clearCave();
    clearJobs();
    clearPaths();
  }
}
