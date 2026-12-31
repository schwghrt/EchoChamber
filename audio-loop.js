// Audio task tab (Sam, 2026-12-27: "some sort of status for each of the steps,
// indicating what the flags/states are"): what every step of the Bridge's
// audio loop is doing, live. The steps are the ones in audioTask(),
// src/audio/audio.cpp. After `mon audio on` the unit sends MSG_LOOP 10 times a
// second (src/audio/loop_report.h), each covering ten 10 ms blocks; a state
// that was on in any of them shows, however short.
//
// Each row below is one piece of the loop: its name in words, the function or
// file it is in the firmware, its state, the numbers behind it, and levels.

import { LOOP_PARTS } from "./packets.js";
import { awakeWhy } from "./sleep.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------------------------------------------------------------- wording
const db = (v, unit = " dB") => (v == null ? "–" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}${unit}`);
const lvl = (v) => (v == null ? "–" : v === -Infinity ? "silent" : `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(0)}`);
const ms = (us) => (us / 1000).toFixed(1);
const many = (n, one, more = one + "s") => `${n >= 65535 ? "65535+" : n} ${n === 1 ? one : more}`;
const list = (...parts) => parts.filter(Boolean).join(" · ");
// States: [text, look]. on = doing its job now, warn = held back or turned
// down, bad = a fault, off = switched off, "" = ready but idle.
const idle = (t) => [t, ""], on = (t) => [t, "on"], warn = (t) => [t, "warn"], bad = (t) => [t, "bad"], off = (t = "Switched off") => [t, "off"];

// A leveller's direction, from its gain in the report before.
let before = null;
function level(r, key) {
  const now = r.gain[key], was = before?.gain[key];
  if (now == null) return "";
  return `${db(now)}${was == null || now === was ? "" : now > was ? ", turning up" : ", turning down"}`;
}
const levelled = (r, key) => (r.now.levellersOn ? `Leveller ${level(r, key)}` : "Leveller off");
const limiter = (r, key) => (r.gain[key] != null && r.gain[key] < 0 ? `limiter taking off ${db(-r.gain[key]).replace("+", "")}` : "");

function canceller(r, k, name) {
  const f = (x) => r.seen[k + x], c = r[k];
  const numbers = list(c.removed == null || Math.abs(c.removed) < 0.5 ? "" : c.removed > 0 ? `Removed ${db(c.removed).slice(1)} in the last second` : `Made it ${db(c.removed).slice(1)} louder in the last second`, c.echo != null && `echo comes back at ${db(c.echo)}`, c.delayMs && `after ${c.delayMs} ms`, c.load && `${c.load.toFixed(0)} % of a core`);
  if (!r.now[k + "On"]) return { s: off(), n: "" };
  if (f("Probing")) return { s: on("Measuring the delay"), n: numbers };
  if (k !== "line" && !(k === "headset" ? r.now.headsetMicOpen : r.now.builtInOpen)) return { s: idle("Its mic is closed"), n: "" };
  if (!f("Echo")) return { s: idle("Nothing to cancel"), n: numbers };
  if (f("Talker")) return { s: warn("Not learning: someone is talking"), n: numbers };
  if (!f("Learning")) return { s: warn(r.now.cancellersHold ? "Not learning: too busy" : "Cancelling"), n: numbers };
  return { s: on("Cancelling and learning"), n: numbers };
}

// ---------------------------------------------------------------- the steps
// ring: the step still runs while the Bridge rings. parts: which of the
// measured times are its own (LoadMeter::Part).
const STEPS = [
  { id: "read", name: "Read", says: "Takes 10 ms of sound from every input.", ring: true, parts: ["peaks", "resampleIn", "dataIn"], rows: [
    ["Blocks", "codec_bus::read", (r) => ({
      s: r.seen.readFailed ? bad("A block didn't arrive") : r.seen.garbage ? bad("Garbage from the codecs") : on("Arriving"),
      n: list(many(r.count.readErrors, "missed", "missed"), many(r.count.rxRestarts, "restart"), many(r.count.clockRebuilds, "clock rebuild"), r.count.garbage && many(r.count.garbage, "garbage block"), "since it started"),
    })],
    ["Measured", "codec_bus::range", (r) => ({ m: [["Cave line", r.level.caveRaw], ["Headset mic", r.level.headsetRaw], ["Mic A", r.level.micA], ["Mic B", r.level.micB], ["Speaker tap", r.level.speakerTap], ["Radio", r.level.radioRaw]] })],
    ["Passed on", "readInputs", (r) => ({
      chips: [["Cave line", true], ["Radio", r.seen.radioRead], ["Headset mic", r.seen.headsetRead], ["Mic A", r.seen.micARead], ["Mic B", r.seen.micBRead], ["Speaker tap", r.seen.tapRead]],
      n: `Goes on to the next steps. To save time, the ${isPhone ? "headset mic only does" : "radio and headset mic only do"} when plugged in, and the last three when something needs them, like Talk with the built-in mics.`,
    })],
    ["Data on the cave line", "modem", (r) => ({
      s: r.seen.dataOut ? on("Sending") : idle("Listening"),
      n: list(many(r.count.dataFrames, "message") + " heard", many(r.count.dataBad, "bad one"), `data band at ${lvl(r.dataBand)} dBFS`),
    })],
  ] },
  { id: "look", name: "Look", says: "Is someone using it? Is it ringing?", ring: true, rows: [
    ["Radio bass cut", "filterRadio", (r) => ({ s: r.now.radioBassCut ? on("On") : off(), m: r.now.radioBassCut ? [["After it", r.level.radioCut]] : null })],
    ["In use?", "noteActivity", (r) => ({
      s: r.seen.settling ? warn("Settling, not counting") : r.seen.inUse ? on("Someone is") : idle("Nothing heard"),
      n: r.seen.caveVoice ? "Someone is talking on the cave line." : "",
      m: [["Loudest", r.level.activity, r.level.activityThreshold]],
    })],
    ["Noises to ignore", "noteActivity", (r) => ({ chips: [["Our line check", r.seen.lineCheck], ["Another unit's noise", r.seen.neighbourNoise], ["Our own data", r.seen.dataOut]] })],
    ["Ring", "sounds::ring", (r) => ({ s: r.seen.ringOut ? on("Ringing out") : r.seen.ringIn ? on("Ringing in") : idle("No"), n: r.seen.ringOut || r.seen.ringIn ? "The ring replaces everything, so steps 3 to 5 don't run." : "" })],
  ] },
  { id: "ready", name: "Get ready", says: "Reads the phone, opens the right mic.", parts: ["ready"], partsNote: "with step 2", rows: [
    ["Plugged in", "setCallPorts", (r) => ({ chips: [["Headset", r.now.headsetIn], ["Radio", r.now.radioIn], ["Cell call", r.now.call]] })],
    ["Talk button", "setPtt", (r) => ({ s: r.seen.ptt ? on("Pressed") : idle("Up") })],
    ["Microphone", "openMics", (r) => ({ s: r.seen.headsetMicOpen ? on("Headset mic open") : r.seen.builtInOpen ? on("Built-in mics open") : idle("Closed") })],
    ["Phone", "readPhone", (r) => ({ s: r.now.loopback ? warn("Loopback test") : r.now.call ? on("In a call") : idle("No call"), m: r.now.call ? [["Phone", r.level.phoneIn]] : null })],
    ["Cave canceller", "startLineCanceller", (r) => ({ s: idle(r.now.lineOnCore0 ? "Runs on core 0" : "Runs on core 1"), n: r.seen.testTone ? "A test tone or the warning sound is playing." : "" })],
  ] },
  { id: "clean", name: "Clean", says: "Takes our own sound back out of the inputs.", parts: ["squeal", "beam", "lineCanceller", "headsetCanceller", "speakerAndWait"], rows: [
    ["Sidetone squeal watch", "watchSidetone", (r) => ({ s: r.seen.squealWatch ? on("Watching") : idle("Not needed"), n: list(many(r.count.sidetoneSqueals, "squeal") + " so far", r.seen.squealWatch && `strongest tone ${db(r.toneShare)} over the rest`) })],
    ["Mic beam", "beamMics", (r) => ({
      s: r.seen.beamSteering ? on("Following the talker") : r.seen.beamOn ? on("Fixed") : idle("Its mics are closed"),
      n: list(`Points ${r.beam.angle === 0 ? "straight ahead" : `${Math.abs(r.beam.angle)}° to mic ${r.beam.angle > 0 ? "B" : "A"}`}`, `beams differ by ${r.beam.spread.toFixed(1)} dB`, `mic B matched by ${db(r.beam.match)}`, many(r.count.beamSwitches, "switch", "switches")),
      m: r.level.beam != null ? [["Beam", r.level.beam]] : null,
    })],
    ["Cave line echo", "cancelEchoes", (r) => ({ ...canceller(r, "line"), m: [["Before", r.level.caveIn], ["After", r.level.caveClean]] })],
    ["Headset echo", "cancelEchoes", (r) => ({ ...canceller(r, "headset"), m: r.level.headsetClean != null ? [["Before", r.level.headsetRaw], ["After", r.level.headsetClean]] : null })],
    ["Speaker echo", "cancelEchoes", (r) => ({ ...canceller(r, "speaker"), m: r.level.builtInClean != null ? [["Before", r.level.beam ?? r.level.micA], ["After", r.level.builtInClean]] : null })],
    ["Core 0 in time?", "cancelEchoes", (r) => ({ s: r.seen.core0Late ? bad("Late") : idle("Yes"), n: `${many(r.count.core0Late, "late block")} since it started` })],
    ["Cave line muted", "muteOwnNoise", (r) => ({ s: r.seen.caveMuted ? warn("Muted") : idle("No"), n: r.seen.caveMuted ? "Until our line check, another unit's noise or a ring is over." : "" })],
  ] },
  { id: "mix", name: "Mix", says: "Levels each voice and adds them up for each output.", parts: ["mixSetup", "mixLoop"], rows: [
    ["Cave line leveller", "prepareCave", (r) => ({
      s: !r.now.levellersOn ? off() : r.now.caveHold ? warn("Held after a ring") : r.seen.echoDecides ? warn("Only turns up over our echo") : on("Working"),
      n: list(level(r, "caveLevel"), `noise at ${lvl(r.level.caveNoise)} dBFS`, r.level.echoFloor > -120 && `our echo up to ${lvl(r.level.echoFloor)}`, r.now.noPhones && "no phones on the line"),
    })],
    ["Cave line gate", "caveRx.gate", (r) => ({
      s: !r.now.caveGateOn ? off("Always open") : r.seen.caveGateOpen ? on("Open") : r.seen.echoDecides ? warn("Turned down: it's our echo") : idle("Shut"),
      n: r.now.caveGateOn && !r.seen.caveGateOpen && r.gain.caveGate > -63 ? `Letting ${db(r.gain.caveGate)} through` : "",
      m: [["Hears", r.level.caveClean, r.level.gateThreshold], ["Into the mix", r.level.caveMix]],
    })],
    ["Microphone", "prepareMic", (r) => ({
      s: r.seen.micOpen ? on(r.now.headsetIn ? "Headset mic" : "Built-in mics") : idle("Closed"),
      n: levelled(r, r.now.headsetIn ? "headsetMicLevel" : "builtInLevel"),
      m: r.seen.micOpen ? [["Into the mix", r.level.micMix]] : null,
    })],
    ["Radio", "radio_gate", (r) => ({
      s: !r.now.radioIn ? idle("Not plugged in") : r.now.radioBreak ? bad("Resting after 60 s") : r.seen.radioReceiving ? on("Receiving") : r.seen.radioSending ? on("Sending") : r.seen.radioKeyed ? on("Still keyed, sending the last 0.5 s") : idle("Quiet"),
      n: !r.now.radioIn ? "" : list(r.seen.radioKeyed && "Keyed", r.seen.radioTones && "playing what it says while keyed", levelled(r, "radioLevel"), r.count.radioTimeouts && `${many(r.count.radioTimeouts, "time")} at the 60 s limit`),
      m: r.now.radioIn ? [["Hears", r.level.radioCut, r.level.radioThreshold], ["Into the mix", r.level.radioMix]] : null,
    })],
    ["Voice prompt", "prompt_player", (r) => ({ s: r.seen.promptLocal ? on("Playing here only") : r.seen.prompt ? on("Playing everywhere") : idle("None"), m: r.seen.prompt ? [["Prompt", r.level.promptMix]] : null })],
    ["Squeal suppressors", "howl.block", (r) => ({
      s: !r.now.howlOn ? off() : r.now.caveNotch || r.now.micNotch ? warn("Cutting a squeal") : idle("No squeal"),
      n: list(r.now.caveNotch && `cave line at ${r.notchHz.cave} Hz`, r.now.micNotch && `microphone at ${r.notchHz.mic} Hz`),
    })],
    ["To the cave line", "caveTx.run", (r) => ({
      s: !r.now.caveSendLevel ? off("Leveller off") : r.seen.limitCave ? warn("Limiting") : r.level.caveSum > -120 ? on("Sending") : idle("Nothing to send"),
      n: list(r.now.caveSendLevel && `Leveller ${level(r, "caveSendLevel")}`, limiter(r, "limitCave"), !r.now.voiceBand && "voice filter off"),
    })],
    ["To the radio", "radioTx.run", (r) => ({
      s: !r.now.radioIn ? idle("Not plugged in") : !r.now.radioSendLevel ? off("Leveller off") : r.seen.limitRadio ? warn("Limiting") : r.seen.radioSending ? on("Sending") : idle("Nothing to send"),
      n: r.now.radioIn ? list(r.now.radioSendLevel && `Leveller ${level(r, "radioSendLevel")}`, limiter(r, "limitRadio")) : "",
    })],
    ["To the headset", "mixSamples", (r) => ({
      s: !r.now.headsetIn ? idle("Not plugged in") : r.seen.limitHeadset ? warn("Limiting") : on("On"),
      n: r.now.headsetIn ? list(`Volume ${db(r.gain.headset)}`, limiter(r, "limitHeadset"), r.now.headsetBassCut && "bass cut on") : "",
    })],
    ["To the speaker", "mixSamples", (r) => ({
      s: r.gain.speaker <= -63 ? off("Volume at 0") : r.now.speakerMuted ? warn("Muted while we talk") : r.seen.limitSpeaker ? warn("Limiting") : on("On"),
      n: list(`Volume and boost ${db(r.gain.speaker)}`, limiter(r, "limitSpeaker"), r.now.speakerBassCut && "bass cut on"),
    })],
    ["To the phone", "mixSamples", (r) => ({ s: !r.now.call ? idle("No call") : r.seen.limitPhone ? warn("Limiting") : on("On"), n: limiter(r, "limitPhone") })],
    ["Tests and taps", "pickSources", (r) => ({ chips: [["Self-test sound", r.now.selfTest], ["Transcript", r.now.voiceTap]] })],
  ] },
  { id: "send", name: "Send", says: "Hands the finished sound to every output.", ring: true, parts: ["outputs", "resampleOut"], rows: [
    ["Sidetone", "addSidetone", (r) => ({ s: r.seen.sidetone ? on("Your voice in the earpiece") : idle("Off while the headset mic is closed"), n: r.gain.sidetone != null ? db(r.gain.sidetone) : "" })],
    ["What goes out", "codec_bus::write", (r) => ({ m: [["Cave line", r.level.caveOut], ["Radio", r.level.radioOut], ["Headset", r.level.headsetOut], ["Speaker", r.level.speakerOut], ["Phone", r.level.phoneOut]] })],
    ["Test sounds", "addTestNoise", (r) => ({ chips: [["Noise", r.seen.testNoise], ["Tone to the phone", r.seen.phoneTone]] })],
    ["Done in time?", "loadMeter.finish", (r) => ({
      s: r.time.longest >= 10000 ? bad("Too late") : r.seen.overLimit ? warn("Over 7 ms: next block skips learning") : on("Yes"),
      n: `${many(r.count.overLimit, "block")} over 7 ms since it started`,
    })],
  ] },
];

// ---------------------------------------------------------------- drawing
const FLOOR = -90;
const pos = (v) => Math.max(0, Math.min(100, ((v - FLOOR) / -FLOOR) * 100));
let built = false;
// An Echo Phone shows nothing about a radio or a cell phone (Sam, 2026-12-31): these rows,
// and what is named so inside the others, stay away.
let isPhone = false;
const BRIDGE_ROWS = ["Radio bass cut", "Radio", "To the radio", "Phone", "To the phone"];
const BRIDGE_PARTS = ["Radio", "Phone", "Cell call", "Tone to the phone"];
const shows = ([name]) => !isPhone || !BRIDGE_PARTS.includes(name);
function fitDevice() {
  for (const s of STEPS) s.rows.forEach(([name], k) => ($(`ar-${s.id}-${k}`).style.display = isPhone && BRIDGE_ROWS.includes(name) ? "none" : ""));
  $("a-ready").querySelector(".ahead p").textContent = isPhone ? "Opens the right mic." : STEPS.find((s) => s.id === "ready").says;
}
const cells = new Map(); // row key -> { state, note, meters, last html }
function build() {
  if (built) return;
  built = true;
  $("a-steps").innerHTML = STEPS.map((s, i) => `<section class="panel astep" id="a-${s.id}" aria-labelledby="ah-${s.id}">
    <div class="ahead"><span class="num">${i + 1}</span><h3 id="ah-${s.id}">${s.name}</h3><p>${s.says}</p><span class="atime" id="at-${s.id}"></span></div>
    <p class="askip" hidden>Skipped while it rings.</p>
    <div class="arows">${s.rows.map(([name, fn], k) => `<div class="arow" id="ar-${s.id}-${k}"><div class="an"><b>${name}</b><code>${fn}</code></div><div class="as"></div><div class="am"></div></div>`).join("")}</div>
  </section>`).join("");
  for (const s of STEPS) s.rows.forEach((_, k) => {
    const el = $(`ar-${s.id}-${k}`);
    cells.set(`${s.id}-${k}`, { state: el.children[1], meters: el.children[2], sHtml: "", keys: "" });
  });
  fitDevice();
}
function drawRow(cell, d) {
  let h = "";
  if (d.s) h += `<span class="chip ${d.s[1]}">${esc(d.s[0])}</span>`;
  if (d.chips) h += `<span class="chips">${d.chips.filter(shows).map(([t, yes]) => `<span class="chip ${yes ? "on" : ""}">${esc(t)}</span>`).join("")}</span>`;
  if (d.n) h += `<small>${esc(d.n)}</small>`;
  if (h !== cell.sHtml) cell.state.innerHTML = cell.sHtml = h;
  const m = (d.m || []).filter(shows), keys = m.map((x) => x[0]).join();
  if (keys !== cell.keys || (m.length && !cell.meters.children.length)) {
    cell.keys = keys;
    cell.meters.innerHTML = m.map(([name]) => `<span class="lab">${esc(name)}</span><span class="meter"><i></i><b hidden></b></span><span class="val"></span>`).join("");
  }
  m.forEach(([, v, threshold], i) => {
    const [, bar, val] = [0, 1, 2].map((k) => cell.meters.children[i * 3 + k]);
    bar.children[0].style.width = (v == null ? 0 : pos(v)) + "%";
    bar.children[1].hidden = threshold == null || threshold === -Infinity;
    if (!bar.children[1].hidden) bar.children[1].style.left = pos(threshold) + "%";
    const t = v == null ? "not read" : lvl(v);
    if (val.textContent !== t) val.textContent = t;
  });
}
// The 10 ms there are for a block, split into the steps. Averages of the last second.
const BUDGET = [["read", "Read"], ["ready", "Look, get ready"], ["clean", "Clean"], ["mix", "Mix"], ["send", "Send"]];
// The processor's speeds, evenly spread on the gauge.
const SPEEDS = [40, 80, 160, 240];
// Quiet mode: an average over this (ms), and it goes one speed up until a restart
// (ListenClock::tooSlow() in src/app/listen_clock.h). A message or a sound raises it too.
const TOO_SLOW = { 40: 6, 80: 7.5 };
// Under the gauges here and on the Main loop tab (Sam, 2026-12-31): why it runs at this speed.
const SPEED_WHY = {
  listening: "Quiet, only listening", talking: "Someone talks here", call: "Cell call", lineCheck: "Checking the cave line", ring: "Ringing",
  prompt: "Voice prompt", warning: "Warning sound", test: "A test", page: "Sending sound to this page", radio: "Radio in use", catchingUp: "Playing what came in while quiet",
  sending: "Sending a data message", phone: "Cell phone plugged in", setting: "40 MHz is off in the settings", tooSlow: "It couldn't keep up at a lower speed", justUsed: "Just used, waiting for more",
};
export const speedWhy = (why) => (why === "awake" ? awakeWhy() ? `Awake. Last use: ${awakeWhy()}` : "Awake" : SPEED_WHY[why] || "");
// A message is over in a second, too short to read: the last jump stays for a while.
const JUMP_MS = 4000;
let jump = null; // { mhz, why, at }
function drawSpeedWhy(r) {
  const { mhz } = r.time, now = Date.now(), text = speedWhy(r.mhzWhy || (fromDemo ? "awake" : ""));
  if (mhz > 40 && mhz < 240 && text) jump = { mhz, text, at: now };
  const past = jump && mhz < jump.mhz && now - jump.at < JUMP_MS;
  $("a-clockn").textContent = past ? `Just now ${jump.mhz} MHz: ${jump.text.replace(/^[A-Z](?=[a-z ])/, (c) => c.toLowerCase())}` : text;
}
export function drawClock(mhz, el = $("a-clock")) {
  const at = (d, r) => [60 - r * Math.cos((d * Math.PI) / 180), 58 - r * Math.sin((d * Math.PI) / 180)].map((x) => x.toFixed(1)).join(" ");
  if (!el.firstChild) {
    const arc = `d="M${at(0, 40)}A40 40 0 0 1 ${at(180, 40)}" pathLength="180"`;
    el.innerHTML = `<path class="tr" ${arc}/><path class="on" ${arc} stroke-dasharray="180 180"/>` +
      SPEEDS.map((s, i) => `<text x="${at(i * 60, 52).split(" ")[0]}" y="${(+at(i * 60, 52).split(" ")[1] + (i % 3 ? 2 : 8)).toFixed(1)}">${s}</text>`).join("") +
      `<line class="nd" x1="60" y1="58" x2="28" y2="58"/><circle cx="60" cy="58" r="4"/><text class="v" x="60" y="80"></text>`;
  }
  const i = SPEEDS.findIndex((s) => mhz <= s), hi = i < 0 ? 3 : i, lo = Math.max(0, hi - 1);
  const deg = 60 * (hi === lo ? 0 : lo + Math.min(1, (mhz - SPEEDS[lo]) / (SPEEDS[hi] - SPEEDS[lo])));
  el.querySelector(".on").style.strokeDashoffset = 180 - deg;
  el.querySelector(".nd").style.transform = `rotate(${deg}deg)`;
  el.querySelector(".v").textContent = `${mhz} MHz`;
  el.setAttribute("aria-label", `Processor speed: ${mhz} MHz`);
}
function drawBudget(r) {
  drawClock(r.time.mhz);
  drawSpeedWhy(r);
  const limit = r.now.quietListen ? TOO_SLOW[r.time.mhz] : 0;
  const sum = (s) => STEPS.find((x) => x.id === s).parts.reduce((a, p) => a + (r.time.parts[p] || 0), 0);
  const parts = LOOP_PARTS.reduce((a, p) => a + (r.time.parts[p] || 0), 0);
  // In quiet mode the unit times its reading but not the rest: that's only in its average.
  const gap = r.time.avg * 100 - parts, other = r.now.quietListen && gap > 100 ? gap : 0, total = parts + other;
  // Over the same second as the average: the last 0.1 s alone can be shorter than that, after the clock went up.
  const worst = Math.max(r.time.worst * 100, r.time.longest);
  $("a-budget").innerHTML = BUDGET.map(([s], i) => [i, sum(s) + (s === "ready" ? other : 0)]).filter(([, us]) => us > 0).map(([i, us]) => `<i class="b${i}" style="width:${Math.min(100, us / 100)}%"></i>`).join("") +
    (limit ? `<span class="lim" style="left:${limit * 10}%" title="Average over this: one speed up"></span>` : "") +
    `<b style="left:${Math.min(100, worst / 100)}%" title="Longest block in the last second"></b>`;
  $("a-bkey").innerHTML = BUDGET.map(([s, name], i) => `<span><i class="b${i}"></i>${other && s === "ready" ? "Look, buffer" : name} ${ms(sum(s) + (s === "ready" ? other : 0))}</span>`).join("") + `<span><i class="free"></i>Spare ${ms(Math.max(0, 10000 - total))}</span>` +
    (limit ? `<span><i class="lim"></i>Bar past ${limit.toFixed(1)}: up to ${r.time.mhz * 2} MHz</span>` : "");
  $("a-btxt").textContent = `${ms(total)} of 10 ms used on average, longest block in the last second ${ms(worst)} ms (white line).`;
  for (const s of STEPS) $("at-" + s.id).textContent = s.parts ? `${ms(sum(s.id))} ms${s.partsNote ? " " + s.partsNote : ""}` : "";
}

// ---------------------------------------------------------------- changes
// Every switch of a flag worth reading back later. The restless ones (learning,
// limiting, "sound over the threshold") are only in the saved file.
const CHANGE_NAMES = {
  readFailed: "Block missed", garbage: "Garbage from the codecs", dataOut: "Sending data", settling: "Settling after a wake", lineCheck: "Line check",
  neighbourNoise: "Another unit's noise", caveVoice: "Voice on the cave line", ringOut: "Ringing out", ringIn: "Ringing in",
  headsetIn: "Headset plugged in", radioIn: "Radio plugged in", ptt: "Talk pressed", call: "Cell call", headsetMicOpen: "Headset mic open", builtInOpen: "Built-in mics open",
  testTone: "Test tone or warning sound", loopback: "Phone loopback", lineProbing: "Measuring the cave line delay", headsetProbing: "Measuring the headset delay", core0Late: "Core 0 late",
  caveMuted: "Cave line muted", selfTest: "Self-test sound", caveHold: "Cave leveller held", caveGateOpen: "Cave gate open", noPhones: "No phones on the line",
  speakerMuted: "Speaker muted", prompt: "Voice prompt", radioReceiving: "Radio receiving", radioSending: "Sending to the radio", radioKeyed: "Radio keyed", radioBreak: "Radio resting after 60 s",
  radioTones: "Radio heard while keyed", caveNotch: "Squeal cut on the cave line", micNotch: "Squeal cut on the mic", sidetone: "Sidetone", testNoise: "Test noise", phoneTone: "Tone to the phone", overLimit: "Block over 7 ms",
};
const PAUSE = 20, LOST_MS = 10000; // reports; how long the note about lost ones stays
const KEEP = 600, KEEP_CHANGES = 300; // reports: one minute
let history = [], changes = [], held = false, last = null, lost = 0, lostAt = 0, lastAt = 0, demo = null, fromDemo = false, live = false;
const clock = (d) => `${d.toTimeString().slice(0, 8)}.${Math.floor(d.getMilliseconds() / 100)}`;

function noteChanges(r, at) {
  if (!last) return;
  for (const [k, name] of Object.entries(CHANGE_NAMES)) {
    const was = last.now[k], is = r.now[k];
    if (is !== was) changes.push([at, name, is ? "on" : "off"]);
    else if (!is && r.seen[k]) changes.push([at, name, "for a moment"]);
  }
  changes = changes.slice(-KEEP_CHANGES);
}
function drawChanges() {
  const h = changes.slice(-60).reverse().map(([at, name, what]) => `<li><time>${clock(at)}</time> ${esc(name)} <b class="${what === "on" ? "on" : ""}">${what}</b></li>`).join("");
  const el = $("a-changes");
  if (el.dataset.n !== String(changes.length) + changes.at(-1)?.[0].getTime()) {
    el.dataset.n = String(changes.length) + changes.at(-1)?.[0].getTime();
    el.innerHTML = h || `<li class="empty">Nothing has changed yet.</li>`;
  }
}

function draw(r) {
  build();
  const ringing = r.level.caveClean == null && (r.seen.ringOut || r.seen.ringIn);
  for (const s of STEPS) {
    const quiet = r.now.quietListen, skip = (ringing || quiet) && !s.ring;
    const el = $("a-" + s.id);
    el.classList.toggle("skip", skip);
    el.querySelector(".askip").hidden = !skip;
    if (skip) el.querySelector(".askip").textContent = quiet ? "Rests in quiet mode: the unit only listens." : "Skipped while it rings.";
    if (!skip) s.rows.forEach(([, , f], k) => drawRow(cells.get(`${s.id}-${k}`), f(r)));
  }
  drawBudget(r);
  drawChanges();
  before = r;
}

// One report from the unit (or the sample).
export function takeLoop(r, dev = "EchoBridgeV2") {
  if ((dev === "EchoPhoneV2") !== isPhone) {
    isPhone = !isPhone;
    if (built) fitDevice();
  }
  if (!r) return;
  const at = new Date();
  // A gap: the unit's main loop or the cable was busy. A long one is no loss: a self-test held the
  // reports up, or the first one was left over from the last time this tab was open.
  const missed = last && r.block > last.block ? Math.round((r.block - last.block) / r.blocks) - 1 : 0;
  if (missed > 0 && missed <= PAUSE) lost += missed, lostAt = Date.now();
  if (last && r.block < last.block && !fromDemo) {
    last = before = null;
    lost = 0;
    changes.push([at, "The unit restarted", ""]);
  }
  noteChanges(r, at);
  last = r;
  lastAt = Date.now();
  history.push([at, r]);
  if (history.length > KEEP) history.shift();
  $("a-body").hidden = false;
  if (!held) draw(r);
  status();
}
function status() {
  if (!last) return;
  const age = Date.now() - lastAt;
  $("a-stale").textContent = held ? "Held. The unit goes on." : age > 1500 ? `Nothing for ${Math.round(age / 1000)} s: the unit is asleep, or it stopped answering.` : lost && Date.now() - lostAt < LOST_MS ? `${many(lost, "report")} skipped, the unit was busy. The audio isn't affected.` : "";
  if (!held && age > 1500) $("a-clockn").textContent = "Last reading, before it stopped";
}

// Everything of the last minute, one line a report, for a spreadsheet or for Claude.
function save() {
  const flat = (o, at = "") => Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? flat(v, at + k + ".") : [[at + k, typeof v === "boolean" ? +v : v === -Infinity ? -127 : v ?? ""]]));
  const rows = history.map(([at, r]) => [["time", at.toISOString()], ...flat(r)]);
  if (!rows.length) return;
  const text = [rows[0].map((c) => c[0]).join(","), ...rows.map((r) => r.map((c) => c[1]).join(","))].join("\n") + "\n";
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  a.download = `echo-audio-${fromDemo ? "sample-" : ""}${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function hold(yes) {
  held = yes;
  $("a-hold").textContent = held ? "Go on" : "Hold";
  $("a-hold").setAttribute("aria-pressed", String(held));
  if (!held && last) draw(last);
  status();
}
export function clearLoop() {
  history = [];
  changes = [];
  last = before = null;
  lost = 0;
  hold(false);
  $("a-body").hidden = true;
  $("a-stale").textContent = "";
}

// How that went, on both tabs that show the reports (audio-paths.js is the other).
function say(text, look = "") {
  for (const id of ["a-msg", "f-msg"]) $(id).textContent = text, look && ($(id).className = "msg " + look);
}
// Asks the unit for the reports, or to stop. The live view (`mon on`) must be running.
export async function loopLive(link, want, again = false) {
  if (want === live) return;
  live = want;
  try {
    if (!want) return void (await link.send("mon audio off\r"));
    if (!again) clearLoop();
    say("");
    await link.send("mon audio on\r");
    const m = await link.waitFor(/MONITOR audio.*|usage: mon.*/, 2500);
    if (/audio on/.test(m[0])) return;
    live = false;
    say(/doesn't have/.test(m[0]) ? "The Echo Phone doesn't report its audio steps yet. This works on an Echo Bridge." : "This unit's firmware doesn't report its audio steps yet. It needs a version newer than 2.0.0-alpha.1. The sample data shows what it looks like.", "note");
  } catch {
    live = false;
    if (!want) return;
    say("The unit didn't answer. Switch to another tab and back to try again.", "bad");
  }
}
export function loopGone() {
  live = false;
}

// Sample data: reports made by the real audio code running on a PC
// (tools/audio_compare/run.sh sample). A PC can't measure the Bridge's times,
// so those are made up here.
export async function startLoopDemo(feed) {
  stopLoopDemo();
  clearLoop();
  fromDemo = true;
  const mine = (demo = { timer: 0 });
  const text = await fetch("audio-sample.txt").then((r) => (r.ok ? r.text() : "")).catch(() => "");
  const lines = text.trim().split("\n").filter(Boolean);
  if (demo !== mine || !lines.length) return;
  let i = 0;
  mine.timer = setInterval(() => {
    if (i % lines.length === 0) last = before = null;
    feed(lines[i++ % lines.length]);
  }, 100);
}
export function sampleTimes(r) {
  const t = r.time.parts, j = (v) => Math.round(v * (0.96 + Math.random() * 0.08));
  const open = r.now.headsetMicOpen || r.now.builtInOpen;
  Object.assign(t, { peaks: j(190), resampleIn: j(r.now.micBRead ? 1000 : 590), dataIn: j(560), ready: j(180), squeal: j(r.now.squealWatch ? 60 : 5), beam: j(r.now.beamOn ? 620 : 5), lineCanceller: 3,
    headsetCanceller: j(r.now.headsetMicOpen ? 430 : 20), speakerAndWait: j(r.now.builtInOpen ? 700 : 40), mixSetup: j(90), mixLoop: j(open ? 1120 : 1010), outputs: j(120), resampleOut: j(700) });
  const total = LOOP_PARTS.reduce((a, p) => a + t[p], 0);
  r.time.longest = Math.round(total * 1.06);
  r.time.worst = Math.round(total * 1.1 / 100);
  r.time.avg = total / 100;
  return r;
}
export function stopLoopDemo() {
  if (!demo) return;
  clearInterval(demo.timer);
  demo = null;
  fromDemo = false;
  clearLoop();
}

export function initLoop() {
  $("a-hold").addEventListener("click", () => hold(!held));
  $("a-save").addEventListener("click", save);
  setInterval(status, 500);
}
