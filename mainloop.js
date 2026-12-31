// Main loop tab (Sam, 2026-12-27: "go ahead and also do the main loop tab"): the 16
// jobs the Bridge's main loop does in turn, what each is doing now and how long it
// takes. After `mon jobs on` the unit sends MSG_JOBS once a second and MSG_JOB_SLOW
// for each job that held up the loop (src/app/loop_watch.h, jobStates() in src/main.cpp).

import { MSG, JOBS, encodeJobs, encodeJobSlow } from "./packets.js";
import { drawClock, speedWhy } from "./audio-loop.js";
import { INPUTS, POWER_WORDS, whyText, span } from "./sleep.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const took = (us) => (us < 1000 ? `${Math.round(us)} µs` : us < 10000 ? `${(us / 1000).toFixed(1)} ms` : us < 1000000 ? `${Math.round(us / 1000)} ms` : `${(us / 1000000).toFixed(1)} s`);

// ---------------------------------------------------------------- wording
const RING = ["", "Telling the other units", "Switching the relay", "Switching on 28 V", "Ringing out", "Switching back", "A ring is coming in"];
const LEDS = ["Status lights", "Ringing-out show", "Ring show", "Start-up show", "One LED, for a test", "LED test", "", "Off while asleep"];
const PROBE = ["", "", "Telling others about the line check", "Line check: tick", "Line check: 150 Hz tone", "Finding the headset's echo"];
const STREAMS = ["status", "audio", "sleep", "power", "cave line", "main loop"];
const bits = (names, x) => names.filter((_, i) => (x >> i) & 1);
// job -> [name, what it's for, firmware name, what it does now(code, figure) -> [chip, note]]. [chip] of code 0 is IDLE.
const IDLE = "Nothing to do";
const TEXT = {
  buttons: ["Buttons and plugs", "Reads the button chip when it reports a change.", "handleExpanderEvents", (c, a) => (c ? ["A change", `It was ${INPUTS[a] || `input ${a}`}.`] : [IDLE])],
  ring: ["Ringing", "Steps through a ring out, and counts the pulses of one coming in.", "ring::service", (c) => [RING[c] || IDLE]],
  app: ["App and sleep", "Talk button, ring sound, prompts,<span class='nophone'> radio keying,</span> quiet and sleep. It sleeps in here.", "app::service", (c, a) => [POWER_WORDS[c - 1] || "Awake", bits(["talking", "radio keyed", "voice prompt", "ringing here", "ringing out"], a).join(", ")]],
  factory: ["Factory test", "Runs the next step of the guided test.", "factory::service", (c) => [c ? "Test running" : IDLE]],
  update: ["Firmware update", "Lets new firmware prove itself, else the old one comes back.", "fwupdate::service", (c) => (c ? ["Trying out new firmware", "It confirms it after a while without trouble."] : [IDLE])],
  monitor: ["This page", "Sends what Echo Chamber shows.", "telemetry::service", (c, a) => [c ? "Sending" : IDLE, c ? bits(STREAMS, a).join(", ") : ""]],
  lineData: ["Cave line data", "Sends and receives messages between units.", "linenet::service", (c, a) => [["Listening", "Sending a message", "Another unit is sending"][c], a < 0 ? "Regular messages are off." : c === 1 ? "" : `Next message in ${span(a * 1000)}.`]],
  sidetone: ["Sidetone guard", "Turns the headset's sidetone down if it squeals.", "sidetoneGuard", (c, a) => (c ? ["Watching", `Sidetone at ${a / 10} dB.`] : [IDLE, a === -32768 ? "Sidetone is off." : "No headset."])],
  log: ["Log", "Writes the unit's log to flash, when it's quiet if it can.", "elog::service", (c, a) => (c ? [`${a} to write`] : [IDLE])],
  battery: ["Battery", "Reads the fuel gauge and the charger every second or two.", "pollBattery", (c, a) => [["Reading it now and then", "The gauge starts over", "Checking for a cell", "Running from it, cable in"][c], a < 0 ? "" : `${a} %`]],
  powerButton: ["Power button", "Asks the charger chip about it, about 7 times a second.", "pollPowerButton", (c) => (c ? ["Ignored for now", "A ring looks like a press until the wake latch is released."] : ["Watching"])],
  leds: ["LEDs", "Draws the lights, and sends only what changed.", "leds::service", (c) => [LEDS[c] || "Drawing"]],
  call: ["Cell call", "Notices a call starting and ending.", "serviceCall", (c) => [["No call", "In a call", "The phone has audio open"][c]]],
  probes: ["Line and headset checks", "Looks for phones on the line, and finds the echoes to cancel.", "serviceAecProbes", (c) => [PROBE[c] || IDLE]],
  console: ["Console", "Reads commands from the USB cable and runs them.", "console::poll", (c) => [c ? "A command" : IDLE]],
  speech: ["Speech to text", "Sends audio to the Transcript tab.", "voxlink::service", (c) => [["Off", "On, nobody talks", "Sending speech"][c]]],
};
const BRIDGE_ONLY = ["powerButton", "call"];
const BUSY = new Set(["app", "leds", "monitor"]); // always have a code; not news
const CALM = { app: 1, monitor: 1, speech: 1 }; // codes up to this one aren't lit; 0 where not listed

// ---------------------------------------------------------------- state
let rep = null, repAt = 0, cpu = null, sample = false, built = false, sort = "order";
const slow = new Map(), hist = []; // hist: the last 2 minutes, { at, r }

function build() {
  if (built) return;
  built = true;
  $("j-rows").replaceChildren(...JOBS.map((k, i) => {
    const [name, what, fn] = TEXT[k], tr = document.createElement("tr");
    tr.id = "j-" + k;
    if (BRIDGE_ONLY.includes(k)) tr.className = "nophone";
    tr.innerHTML = `<td>${i + 1}</td><td><b>${name}</b><small>${what}</small><code>${fn}</code></td><td></td><td></td><td></td><td></td><td></td>`;
    return tr;
  }));
}
const shown = new Map();
function cell(tr, i, h) {
  const key = tr.id + i;
  if (shown.get(key) === h) return;
  shown.set(key, h);
  tr.children[i].innerHTML = h;
}
const average = (r) => (r.laps ? r.jobs.reduce((a, j) => a + j.us, 0) / r.laps : 0); // us a lap
function drawTiles() {
  const s = rep.windowMs / 1000, sum = rep.jobs.reduce((a, j) => a + j.us, 0), awake = Math.max(1, rep.windowMs - rep.sleptMs);
  const share = (100 * sum) / (awake * 1000);
  $("j-tiles").innerHTML = [
    [Math.round(rep.laps / s), "laps a second"], [`${share.toFixed(0)} %`, rep.sleptMs ? "of its time awake at work" : "of the time at work"],
    [took(average(rep)), `average lap, ${rep.shortestLap != null ? `${took(rep.shortestLap)} to` : "longest"} ${took(rep.longestLap)} just now`], [took(rep.worstLap), `longest since the start, ${span(Math.max(0, rep.nowMs - rep.worstLapAt))} ago`],
    [String(rep.slow), `time${rep.slow === 1 ? "" : "s"} a job took over ${rep.slowMs} ms`],
  ].map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join("");
  const task = (n) => cpu?.tasks.find((t) => t.name === n)?.load;
  const audio = task("audio"), loop = task("loopTask");
  $("j-core").textContent = audio == null || loop == null ? "" : `Of core 1, the audio task uses ${audio.toFixed(0)} % and the main loop itself ${loop.toFixed(loop < 10 ? 1 : 0)} %. The times below are by the clock, so they include the audio task cutting in.`;
}
function drawRows() {
  const total = Math.max(1, rep.jobs.reduce((a, j) => a + j.us, 0));
  const here = document.body.classList.contains("ephone") ? JOBS.filter((k) => !BRIDGE_ONLY.includes(k)) : JOBS;
  for (const j of rep.jobs) {
    const tr = $("j-" + j.job), text = TEXT[j.job];
    if (!tr) continue; // a job this page doesn't know yet
    cell(tr, 0, String(here.indexOf(j.job) + 1));
    const [chip, note] = text[3](j.doing, j.arg), idle = j.doing <= (CALM[j.job] ?? 0);
    const sub = [note, j.over && "For a moment.", !BUSY.has(j.job) && idle && j.lastS != null && `Last busy ${j.lastS < 1 ? "just now" : span(j.lastS * 1000) + " ago"}.`].filter(Boolean).join(" ");
    cell(tr, 2, `<span class="chip ${idle ? "" : "on"}">${esc(chip || IDLE)}</span>${sub ? `<small>${esc(sub.replace(/^./, (c) => c.toUpperCase()))}</small>` : ""}`);
    cell(tr, 3, rep.laps ? took(j.us / rep.laps) : "–");
    cell(tr, 4, `<span class="wshare"><i style="width:${((100 * j.us) / total).toFixed(0)}%"></i></span>${((100 * j.us) / (Math.max(1, rep.windowMs - rep.sleptMs) * 1000)).toFixed(1)} %`);
    cell(tr, 5, took(j.longest));
    const ms = j.worst / 1000;
    cell(tr, 6, `<span class="${ms >= rep.slowMs ? "jslow" : ""}">${took(j.worst)}</span>`);
  }
  const key = { order: (j) => JOBS.indexOf(j.job), time: (j) => -j.us, worst: (j) => -j.worst }[sort];
  const want = rep.jobs.filter((j) => TEXT[j.job]).sort((a, b) => key(a) - key(b)).map((j) => "j-" + j.job), body = $("j-rows");
  if ([...body.children].map((c) => c.id).join() !== want.join()) body.append(...want.map((id) => $(id)));
}
function drawSlow() {
  const list = [...slow.values()].sort((a, b) => b.n - a.n);
  const h = list.map((e) => {
    const at = new Date(repAt - (rep.nowMs - e.atMs)), name = TEXT[e.job]?.[0] || e.job;
    const why = e.job === "console" && e.note ? `The command was "${e.note}".` : e.job === "app" ? (e.note && !["-", "not quiet"].includes(e.note) ? `Probably a try to sleep. What last stopped one: ${whyText(e.note)}.` : "") : "";
    return `<li><time>${at.toTimeString().slice(0, 8)}</time><div><b>${esc(name)}</b>${why ? `<small>${esc(why)}</small>` : ""}</div><span class="chip ${e.us >= 300000 ? "warn" : ""}">${took(e.us)}</span></li>`;
  }).join("") || `<li class="empty">None since the start.</li>`;
  if (shown.get("slow") !== h) shown.set("slow", h), ($("j-slow").innerHTML = h);
}
// What the longest lap of one report was made of, the biggest parts first.
function parts(r) {
  const list = r.jobs.filter((j) => j.inLongest).sort((a, b) => b.inLongest - a.inLongest);
  const top = list.filter((j, i) => i < 5 && j.inLongest >= r.longestLap * 0.04), rest = r.longestLap - top.reduce((a, j) => a + j.inLongest, 0);
  return top.length ? [...top.map((j) => [TEXT[j.job]?.[0] || j.job, j.inLongest]), ["the rest", Math.max(0, rest)]] : [];
}
const speed = (r) => (r.mhzTop > r.mhz ? `${r.mhz} MHz, up to ${r.mhzTop}` : `${r.mhz} MHz`);
function drawSpeed() {
  $("j-clockbox").hidden = !rep.mhz; // older firmware doesn't say
  $("j-laps").style.gridTemplateColumns = rep.mhz ? "" : "1fr";
  if (!rep.mhz) return;
  drawClock(rep.mhz, $("j-clock"));
  const why = speedWhy(rep.mhzWhy);
  // Asleep it's only up for a few ms at every blink, and tells every 12 s.
  if (rep.sleptMs) return void ($("j-clockn").textContent = "Asleep, up for a moment at each blink. New figures every 12 s");
  $("j-clockn").textContent = rep.mhzTop > rep.mhz ? `Up to ${rep.mhzTop} MHz in the last second${why ? `: ${why.replace(/^[A-Z](?=[a-z ])/, (c) => c.toLowerCase())}` : ""}` : why;
}
const H = 190, L = 58, B = 26, T = 10;
let hover = null, geo = null;
function drawChart() {
  const box = $("j-chart"), W = Math.max(300, box.clientWidth || 700), now = Date.now(), from = now - 120000;
  // Tenfold steps: a lap is 1 ms or 200, and both have to be readable.
  const list = hist.filter((h) => h.at >= from && h.r.laps), low = (r) => Math.min(average(r), r.shortestLap ?? Infinity) || 1;
  const lo = Math.floor(Math.log10(Math.min(1000, ...list.map((h) => low(h.r))))), hi = Math.max(lo + 1, Math.ceil(Math.log10(Math.max(10000, ...list.map((h) => h.r.longestLap)))));
  const x = (t) => L + ((W - L - 8) * (t - from)) / 120000, y = (us) => T + (H - T - B) * (1 - (Math.log10(Math.max(us, 10 ** lo)) - lo) / (hi - lo)), S = [];
  for (let e = lo; e <= hi; e++) S.push(`<line x1="${L}" x2="${W - 8}" y1="${y(10 ** e)}" y2="${y(10 ** e)}" stroke="#2a3136"/><text x="${L - 8}" y="${y(10 ** e) + 4}" text-anchor="end">${e < 3 ? `${10 ** e} µs` : e < 6 ? `${10 ** (e - 3)} ms` : `${10 ** (e - 6)} s`}</text>`);
  for (const s of W < 450 ? [120, 60, 0] : [120, 90, 60, 30, 0]) S.push(`<text x="${x(now - s * 1000)}" y="${H - 6}" text-anchor="${s === 120 ? "start" : s ? "middle" : "end"}">${s ? `−${s} s` : "now"}</text>`);
  const w = Math.max(2, (W - L - 8) / 120 - 2);
  list.forEach((h, i) => S.push(`<rect x="${Math.max(L, x(h.at) - w).toFixed(1)}" y="${y(h.r.longestLap).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(1, y(low(h.r)) - y(h.r.longestLap)).toFixed(1)}" rx="1.5" fill="#6cc3b5" opacity="${hover === i ? 1 : hover == null ? 0.45 : 0.25}"/>`));
  // Asleep there's only a report every 12 s: no line across that.
  const line = list.map((h, i) => `${i && h.at - list[i - 1].at < 3000 ? "L" : "M"}${Math.max(L, x(h.at) - w / 2).toFixed(1)} ${y(average(h.r)).toFixed(1)}h.1`).join("");
  if (line) S.push(`<path d="${line}" fill="none" stroke="var(--ink)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`);
  $("j-rkey").textContent = rep.shortestLap != null ? "Shortest to longest" : "Average to longest (the shortest needs newer firmware)";
  let svg = box.querySelector("svg");
  if (!svg) {
    box.innerHTML = `<svg tabindex="0" role="img"></svg><div id="j-tip" class="ctip" hidden></div>`;
    svg = box.querySelector("svg");
  }
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("aria-label", "The shortest, average and longest lap in each second of the last two minutes. Arrow keys step through it.");
  svg.innerHTML = S.join("");
  geo = { list, x, W };
  const made = parts((list[hover ?? list.length - 1] || {}).r || rep);
  $("j-made").innerHTML = made.length ? `${hover == null ? "The latest one" : "This one"}: ${made.map(([n, us]) => `${esc(n)} <b>${took(us)}</b>`).join(", ")}.` : "";
  const tip = $("j-tip"), h = hover == null ? null : list[hover];
  tip.hidden = !h;
  if (!h) return;
  const left = (x(h.at) * box.clientWidth) / W;
  tip.innerHTML = `<b>${took(average(h.r))} average</b><div>${h.r.shortestLap != null ? `Shortest ${took(h.r.shortestLap)}, longest` : "Longest"} ${took(h.r.longestLap)}</div>${h.r.mhz ? `<div>${speed(h.r)}${h.r.mhzWhy && h.r.mhzWhy !== "awake" ? `: ${speedWhy(h.r.mhzWhy)}` : ""}</div>` : ""}<div>${Math.round((h.r.laps * 1000) / h.r.windowMs)} laps a second</div>${parts(h.r).map(([n, us]) => `<div>${esc(n)}: ${took(us)}</div>`).join("")}`;
  tip.style.left = left > box.clientWidth / 2 ? "auto" : `${left + 12}px`;
  tip.style.right = left > box.clientWidth / 2 ? `${box.clientWidth - left + 12}px` : "auto";
}

// ---------------------------------------------------------------- in and out
function draw() {
  if (!rep || $("p-loop").hidden) return;
  build();
  $("j-body").hidden = false;
  drawTiles();
  drawSpeed();
  drawChart();
  drawRows();
  drawSlow();
}
export const drawJobs = draw;
export function takeJobs(r) {
  if (rep && r.nowMs < rep.nowMs) slow.clear(), (hist.length = 0); // restarted
  rep = r;
  repAt = Date.now();
  hist.push({ at: repAt, r });
  if (hist.length > 130) hist.shift(), hover != null && hover--;
  if (hover < 0) hover = null;
  draw();
}
export function takeJobSlow(e) {
  slow.set(e.n, e);
  if (slow.size > 200) slow.delete(Math.min(...slow.keys()));
  draw();
}
export function takeJobsCpu(c) {
  cpu = c;
}
export function clearJobs(isSample = false) {
  sample = isSample;
  rep = cpu = hover = null;
  slow.clear();
  hist.length = 0;
  $("j-body").hidden = true;
  $("j-msg").textContent = "";
}
// Right after `mon on` was answered, so the unit is awake.
export async function jobsLive(link) {
  const m = $("j-msg");
  try {
    await link.send("mon jobs on\r");
    const r = await link.waitFor(/MONITOR jobs.*|usage: mon.*/, 2500);
    m.textContent = "";
    if (/^MONITOR jobs on/.test(r[0])) return;
    m.className = "msg note";
    m.textContent = /doesn't have/.test(r[0]) ? "The Echo Phone doesn't report this yet. It works on an Echo Bridge." : "This unit's firmware doesn't report this yet. It needs a newer one. The sample data shows what it looks like.";
  } catch {
    m.className = "msg bad";
    m.textContent = "The unit didn't answer. Disconnect and connect to try again.";
  }
}
function save() {
  if (!hist.length) return;
  const rows = [["at", "laps", "window_ms", "slept_ms", "longest_lap_us", "average_lap_us", "shortest_lap_us", "mhz", "fastest_mhz", "why_fastest", ...JOBS.flatMap((k) => [`${k}_us`, `${k}_longest_us`, `${k}_in_longest_lap_us`])],
    ...hist.map(({ at, r }) => [new Date(at).toISOString(), r.laps, r.windowMs, r.sleptMs, r.longestLap, Math.round(average(r)), r.shortestLap ?? "", r.mhz ?? "", r.mhzTop ?? "", r.mhzWhy ?? "", ...JOBS.flatMap((k) => ((j) => [j?.us ?? "", j?.longest ?? "", j?.inLongest ?? ""])(r.jobs.find((x) => x.job === k)))]), [],
    ["slow_job", "at", "took_us", "note"], ...[...slow.values()].sort((a, b) => a.n - b.n).map((e) => [e.job, new Date(repAt - (rep.nowMs - e.atMs)).toISOString(), e.us, `"${e.note.replace(/"/g, '""')}"`])];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([rows.map((x) => x.join(",")).join("\n") + "\n"], { type: "text/csv" }));
  a.download = `echo-main-loop-${sample ? "sample-" : ""}${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export function initJobs() {
  $("j-save").addEventListener("click", save);
  $("j-sort").addEventListener("change", (e) => ((sort = e.target.value), draw()));
  const box = $("j-chart"), at = (e) => {
    if (!geo?.list.length) return;
    const px = ((e.clientX - box.getBoundingClientRect().left) * geo.W) / box.clientWidth;
    hover = geo.list.reduce((b, h, i) => (Math.abs(geo.x(h.at) - px) < Math.abs(geo.x(geo.list[b].at) - px) ? i : b), 0);
    drawChart();
  };
  box.addEventListener("pointermove", at);
  box.addEventListener("pointerdown", at);
  const off = () => ((hover = null), rep && drawChart());
  box.addEventListener("pointerleave", off);
  box.addEventListener("focusout", off);
  box.addEventListener("keydown", (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!by || !geo?.list.length) return;
    e.preventDefault();
    hover = Math.max(0, Math.min(geo.list.length - 1, (hover ?? (by > 0 ? -1 : geo.list.length)) + by));
    drawChart();
  });
  addEventListener("resize", draw);
}

// ---------------------------------------------------------------- sample data
// Made up, following the Monitor's sample minute. The times are guesses, not measured.
export function jobsSample(send) {
  const US = { buttons: 1, ring: 3, app: 55, factory: 1, update: 1, monitor: 60, lineData: 6, sidetone: 3, log: 2, battery: 4, powerButton: 5, leds: 30, call: 2, probes: 5, console: 3, speech: 1 };
  const TOP = { app: 900, monitor: 1900, battery: 3400, powerButton: 900, leds: 2600, console: 40, buttons: 700, probes: 60, lineData: 300 };
  const worst = Object.fromEntries(JOBS.map((k) => [k, (TOP[k] || 90) * 2.2])), last = {};
  let n = 0, was = "", count = 0;
  const T0 = 2 * 3600000;
  worst.console = 82000, worst.log = 46000;
  const slowJob = (nowMs, us, job, note = "") => send(MSG.JOB_SLOW, encodeJobSlow({ n: ++count, atMs: nowMs, us, job, note }));
  return (phase, s) => {
    const nowMs = T0 + Math.round(s * 1000), nap = phase === "asleep";
    if (nap && n++ % 3) return;
    const laps = nap ? 3 : phase === "call" ? 610 : 790, news = phase !== was;
    const code = {
      buttons: news && phase === "ptt" ? [1, 15] : [0, 15], ring: phase === "ringin" ? [6, 0] : [0, 0],
      app: [{ idle2: 2, ready: 3, asleep: 4 }[phase] || 1, { ptt: 3, cave: 2, ringin: 8 }[phase] || 0], monitor: [1, 63],
      lineData: [Math.round(s) % 8 ? 0 : 1, 30 - (Math.floor(s) % 30)], sidetone: [0, -60], battery: [0, 78], leds: [phase === "ringin" ? 2 : nap ? 7 : 0, 0],
      call: [phase === "call" ? 1 : 0, 0], probes: [phase === "idle2" && news ? 3 : 0, 0],
    };
    const jobs = JOBS.map((job) => {
      const wob = 0.9 + 0.2 * Math.random(), longest = Math.max(US[job] * 3, (TOP[job] || 60) * (0.7 + 0.5 * Math.random())), [doing, arg] = code[job] || [0, 0];
      if (doing) last[job] = s;
      worst[job] = Math.max(worst[job], longest);
      return { job, us: US[job] * laps * wob, longest, worst: worst[job], doing, arg, over: job === "buttons" && !!doing, lastS: last[job] == null ? null : Math.floor(s - last[job]) };
    });
    if (news && phase === "ready") worst.app = Math.max(worst.app, 1900000), slowJob(nowMs, 1900000, "app", "line check");
    if (!was) slowJob(nowMs - 7000000, 82000, "console", "selftest"), slowJob(nowMs - 1300000, 46000, "log");
    was = phase;
    // One job at its longest, the others about as always.
    const big = jobs.reduce((a, j) => (j.longest > a.longest ? j : a));
    for (const j of jobs) j.inLongest = j === big ? j.longest : ["app", "monitor", "leds"].includes(j.job) ? j.longest * Math.random() * 0.6 : US[j.job] * 1.5;
    const longestLap = jobs.reduce((a, j) => a + j.inLongest, 0);
    const quiet = ["idle2", "ready", "asleep"].includes(phase), sending = !nap && Math.round(s) % 8 === 0;
    const mhz = quiet ? 40 : 240, mhzTop = quiet && sending ? 80 : mhz, shortestLap = jobs.reduce((a, j) => a + j.us, 0) / laps * 0.45;
    send(MSG.JOBS, encodeJobs({ mhz, mhzTop, mhzWhy: mhzTop === 240 ? "awake" : mhzTop === 80 ? "sending" : "listening", shortestLap, nowMs, windowMs: nap ? 3000 : 1000, laps, longestLap, sleptMs: nap ? 2930 : 0, worstLap: Math.max(worst.app, 82400), worstLapAt: worst.app > 82400 ? T0 + 51000 : T0 - 7000000, slow: count, slowMs: 30, jobs }));
  };
}
