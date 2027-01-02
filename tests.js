// Self-test tab (web/flasher, Echo Chamber). Sam 2026-12-19: run the tests
// from the page and see how they went, graphically; then (same day) "walk
// through all of this, and include the factory tests: I want to test
// everything".
//
// Two kinds of part, both driven over the console:
// 1. Self-tests: `selftest <suite> ui`. The unit prints one "ST|..." line
//    per check (src/audio/dsp_selftest.h):
//      ST|<suite>|begin|<title>
//      ST|<suite>|check|<pass|fail|skip>|<reading>|<lowest ok>|<highest ok>|<unit>|<name>|<detail>
//      ST|<suite>|prof|<group>|<name>|<us>
//      ST|<suite>|end|<failed>|<checks>
// 2. Factory steps (src/app/factory.cpp): `factory list ui` gives the steps
//    (FSTEP|<n>|<name>|<question>|<prompt>), `factory from <n> to <m>` runs
//    some of them. The unit prints "FACTORY >> <what to do>" and, per step,
//    "FACTORY step n/N name: PASS|FAIL|SKIP (detail)", then "FACTORY RESULT".
//    The page shows the instruction big, with Yes / No / Skip buttons (the
//    unit's own Ring = yes and PTT = no work too).
// The Full test runs everything in an order that needs the fewest cable
// changes, and stops to tell you what to plug in or unplug. The last result
// of each part is kept in this browser, so the next run shows what moved.

import { idOf, sn } from "./hwid.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
const SELFTEST_IDLE_MS = 30000; // no test line for this long = the unit stopped answering
const FACTORY_IDLE_MS = 45000;  // guided steps repeat their prompt every 10 s

// The parts. `checks` is only for the progress bar before the first run.
const PARTS = {
  hw: { kind: "factory", range: "auto", title: "Hardware checks", time: "about 20 s", checks: 7,
    what: "Every chip answers, battery and charger, codecs, a speaker tone heard by every built-in mic, the empty cave line, a short ring out, the flash log.",
    warn: "Unplug the headset, radio, cell phone and cave line first. Plays a tone and a short ring." },
  board: { kind: "selftest", cmd: "board", title: "Chips and settings", time: "about 2 s", checks: 37,
    what: "Low level, silent: every chip answers, every setting we wrote to the codecs, charger, fuel gauge, LED driver and keypad reads back the same, codecs locked to the bus, then memory, stacks, flash and the last restart." },
  audio: { kind: "selftest", cmd: "audio", title: "Routing", time: "about 3 s", checks: 25,
    what: "A tone into each input in turn; checks which outputs it reaches against the mix-minus table." },
  dsp: { kind: "selftest", cmd: "dsp", title: "Audio blocks", time: "about 15 s", checks: 37,
    what: "Each processing block on made-up signals: still does its job, still fits its time. Then the live load. Silent." },
  echo: { kind: "selftest", cmd: "echo", title: "Echo cancellers", time: "about 12 s", checks: 2,
    what: "Hiss out of the cave line and the earpiece (headset in) or speaker (headset out); how much echo each canceller removes on this unit.",
    warn: "Plays 3.5 s of hiss on the cave line. Headset in: hiss in the earpiece, so take it off your head." },
  beam: { kind: "selftest", cmd: "beam", title: "Mic beam", time: "about 5 s", checks: 4,
    what: "Hiss from the unit's own speaker as a talker off to one side. Every built-in mic must hear it about equally loud, and on a Bridge the beam must turn to it.",
    warn: "Unplug the headset first. Plays 4 s of hiss on the speaker." },
  hands: { kind: "factory", range: "guided", title: "Hands-on checks", time: "about 7 min", checks: 24,
    what: "Every button, the LEDs, speaker sound, the headset, the radio, the cell phone port, the cave wires (shorted, then with a phone: ring it, ring in, voice both ways, data to a second Bridge) and the power button. The page tells you what to do at each step.",
    warn: "Have a headset, two radios, a phone with its cable and a cave phone on a line at hand." },
  // Parts of the Full test only.
  hands1: { kind: "factory", title: "Hands-on: buttons, LEDs, speaker, headset", checks: 12,
    what: "Every front button, the LEDs, speaker sound, then the headset: detect, its PTT, mic and earpiece." },
  echoHs: { kind: "selftest", cmd: "echo", title: "Echo cancellers, headset in", checks: 2,
    what: "The same echo test with the headset in: the earpiece-to-mic canceller this time." },
  hands2: { kind: "factory", title: "Hands-on: radio, cell phone, cave wires, power", checks: 12,
    what: "Radio detect, receive and send, the cell phone port, then the cave wires: shorted, then with a phone on them (find it, ring it, ring in, voice from it, a tone to it), data both ways with a second Bridge. Then the power button." },
};
// Audio-block groups: the part of a check's name before ": ".
const GROUPS = {
  "echo canceller": ["Echo canceller", "A private copy on a made-up echo: learns it, keeps working while both ends talk, follows a changed line."],
  "resample in": ["48 → 16 kHz (into the mixer)", "Speech band level, and the 10 kHz and modem tones kept out."],
  "resample out": ["16 → 48 kHz (to the codecs)", "Speech band level, and the mirror images kept out."],
  beam: ["Mic beam (made-up talker)", "A talker from three directions: the beam must turn to the nearest of its own. With two mics it must also match B to A."],
  squeal: ["Squeal suppressor", "Ignores hiss; catches a 2 kHz squeal fast and notches it."],
  limiter: ["Output limiter", "Never past its ceiling; lets go afterwards."],
  leveller: ["Leveller (ALC)", "Brings quiet speech to −20 dBFS, ignores a click, turns loud speech down, leaves line hiss alone."],
  "cave gate": ["Cave line gate", "Keeps an idle line's hiss off the speaker and headset; opens on speech, even quiet speech."],
  "echo floor": ["Cave line echo floor", "Our own echo from the cave line can't turn the cave leveller up; a talker over it still does."],
  "voice band filter": ["Voice band filter", "The 300–3400 Hz send filter on the cave line and radio."],
  modem: ["Line modem", "A data frame through 30 dB of line loss and noise."],
  "audio task load": ["Live load", "The real audio task, right now, whatever the unit is doing."],
  chips: ["Chips on I2C", "Each chip answers at its address."],
  "codec A": ["Codec A", "Its TDM setup in place, running and locked to the 48 kHz bus, no clock errors, every register we wrote reads back the same."],
  "codec B": ["Codec B", "As codec A."],
  "codec C": ["Codec C (built-in mics)", "As codec A."],
  keypad: ["Keypad / port expander", "Pin directions, pull-ups, interrupts and the outputs we set, read back."],
  "LED driver": ["LED driver", "Chip on, scan lines, currents and brightness, read back."],
  charger: ["Charger", "Watchdog off, discharge limit and cutoff, charge current and voltage, thermistor, button setup, faults."],
  "fuel gauge": ["Fuel gauge", "Started with our cell settings, battery seen, voltage, temperature and learned capacity sane."],
  memory: ["Memory", "Free RAM (now and the lowest it has been), PSRAM, and the least stack each task has had left."],
  flash: ["Flash", "Which firmware slot is running and whether it's marked good; the voice prompt image."],
  processor: ["Processor", "Chip temperature, clock speed and why it last restarted (a crash or brownout fails)."],
  "audio clocks": ["Audio clocks", "Real sample rates against the system timer. Off = the low, slow \u201calien\u201d sound."],
};

// Shown in the parts list, in this order.
const LISTED = ["hw", "board", "audio", "dsp", "echo", "beam", "hands"];

// Friendlier names for the factory steps in the results (firmware names
// are short, for the 23-character log entries).
const FNAME = {
  chips: "Every chip answers (I2C)", power: "Battery, gauge and charger", codecs: "Codecs set up, clock locked",
  "speaker>mics": "Speaker tone reaches every mic", "cave line open": "Empty cave line reads open",
  "ring out": "Ring out, wake latch clears", "flash log": "Flash log writes and reads back",
  "btn spk up": "Speaker volume up button", "btn spk down": "Speaker volume down button",
  "btn hs up": "Headset volume up button", "btn hs down": "Headset volume down button",
  "btn ring": "Ring button", "btn ptt": "PTT button", leds: "LEDs, every colour", "speaker sound": "Speaker sounds clean",
  "headset in": "Headset detected", "headset ptt": "Headset PTT", "headset mic": "Headset mic", earpiece: "Earpiece sounds clean",
  "radio in": "Radio detected", "radio receive": "Radio receive", "radio send": "Radio send", "cell port": "Cell phone port",
  "cave phones": "Cave phone found on the wires", "ring phone": "Rings the cave phone", "ring in": "Ring in from a cave phone",
  "cave voice": "Voice from the cave phone", "cave send": "Beeps reach the cave phone",
  "cave short": "Shorted cave wires read as shorted", "data link": "Data both ways with a second Bridge",
  "power button": "Power button",
};
// What an automatic factory step is doing (they print no prompt).
const FDOING = {
  chips: "Asking every chip on the I2C buses to answer", power: "Reading the battery gauge and the charger",
  codecs: "Checking the codecs and their clock", "speaker>mics": "Playing a tone on the speaker; every built-in mic must hear it",
  "cave line open": "Checking the empty cave line", "ring out": "Ringing the empty line for 1.5 s",
  "flash log": "Writing a log entry and reading it back",
};
// Page-side stops in the Full test.
const ASK = {
  prep: { title: "Get ready",
    html: `<p>Unplug the <b>headset</b>, the <b>radio</b>, the <b>cell phone</b> and the <b>cave line</b> from the unit, and keep it on its USB cable.</p>
      <p>Have these at hand for the hands-on part: a headset, two radios (one to plug in, one to talk and listen), a phone with its USB cable, cave wires with a cave phone on them, a short wire to short them, and a second Bridge if you have one (the page tells you when). An Echo Phone needs no radios and no phone with a USB cable.</p>
      <p>It takes about 10 minutes. The unit's own Ring button answers <b>yes</b> and PTT answers <b>no</b>, the same as the buttons here.</p>` },
  hsEcho: { title: "Headset echo",
    html: `<p>Leave the <b>headset plugged in</b>, but take it <b>off your head</b> and lay it down: the next test plays 3.5 s of hiss in the earpiece and some on the cave line.</p>` },
};

let api = null;
let run = null; // { suites, order, raw, started, unit, busy, demo, current, ask, abort }
let last = null; // previous results for this kind of unit (localStorage)
let waiter = null; // { resolve, reject, timer, idle }
let fcollect = null; // FSTEP lines while `factory list ui` answers
let tick = null;

// ---------------------------------------------------------------- storage
const KEY = (dev) => "echo-tests-" + (dev || "unit");
function loadLast(dev) {
  try {
    const t = localStorage.getItem(KEY(dev));
    return t ? JSON.parse(t) : null;
  } catch {
    return null;
  }
}
// Each part that finished replaces its own values; the others keep theirs.
function saveLast(dev, r) {
  try {
    const old = loadLast(dev) || { vals: {}, counts: {} };
    for (const s of Object.values(r.suites)) {
      if (s.state !== "pass" && s.state !== "fail") continue;
      for (const k of Object.keys(old.vals)) if (k.startsWith(s.id + "|")) delete old.vals[k];
      for (const c of s.checks) if (Number.isFinite(c.v)) old.vals[s.id + "|" + c.name] = c.v;
      old.counts[s.id] = s.checks.length;
    }
    old.at = r.started.toISOString();
    localStorage.setItem(KEY(dev), JSON.stringify(old));
  } catch {}
}

// ---------------------------------------------------------------- parsing
const num = (s) => (s === "" || s == null ? NaN : parseFloat(s));
function newPart(id, from, to) {
  const d = PARTS[id];
  const p = { id, kind: d.kind, cmd: d.cmd, title: d.title, what: d.what, state: "wait", checks: [], prof: [], fails: 0, total: 0, from, to };
  p.expected = d.kind === "factory" && from ? to - from + 1 : d.checks;
  return p;
}
function take(line) {
  if (!run) return;
  let t = line.trim();
  if (!t || /BUS [0-9A-F]{18,}/i.test(t) || /^VOX [A-Za-z0-9+/=]{16,}/.test(t)) return;
  // Firmware up to December 2026 prints the routing results in the middle of
  // its table's rows ("  cave line    ST|audio|check|..."), so they were lost:
  // 25 checks missing from the heading and no Routing details (Sam, 2026-12-27).
  // The row's own pieces go together again for the saved text.
  const at = t.search(/ST\|[a-z]+\|(begin|check|prof|end)\|/);
  if (at > 0) run.rowText = (run.rowText || "") + line.slice(0, line.indexOf(t.slice(at)));
  if (at >= 0) t = t.slice(at);
  else if (run.rowText) {
    t = (run.rowText + line).trim();
    run.rowText = "";
  }
  run.raw.push(t);
  const p = run.current && run.suites[run.current];
  if (!p) return;
  let m;
  if (t.startsWith("ST|")) {
    const f = t.split("|");
    if (p.kind !== "selftest" || f[1] !== p.cmd) return;
    const kind = f[2];
    if (kind === "begin") {
      p.state = "running";
      p.started = Date.now();
    } else if (kind === "check") {
      p.checks.push({ result: f[3], v: num(f[4]), lo: num(f[5]), hi: num(f[6]), unit: f[7] || "", name: f[8] || "", detail: f.slice(9).join("|") });
    } else if (kind === "prof") {
      p.prof.push({ group: f[3], name: f[4], us: num(f[5]) });
    } else if (kind === "end") {
      p.fails = +f[3] || 0;
      p.total = +f[4] || 0;
      p.state = p.checks.some((c) => c.result === "skip") && !p.total ? "skip" : p.fails ? "fail" : "pass";
      return settle(true);
    }
    rearm();
  } else if (p.kind === "factory" && t.startsWith("FACTORY")) {
    if ((m = t.match(/^FACTORY step (\d+)\/(\d+) (.+?): (PASS|FAIL|SKIP) \((.*)\)$/))) {
      const n = +m[1], name = m[3], res = m[4].toLowerCase();
      p.checks.push({ result: res, v: NaN, lo: NaN, hi: NaN, unit: "", name: FNAME[name] || name, detail: m[5], step: n });
      if (res === "fail") p.fails++;
      p.cur = n + 1;
      p.prompt = "";
      p.hint = "";
      p.stepAt = Date.now();
    } else if ((m = t.match(/^FACTORY >> (.*?)(?: \(still waiting, step \d+\/\d+\))?$/))) {
      p.prompt = m[1];
    } else if ((m = t.match(/^FACTORY that was (.*)$/))) {
      p.hint = "That was " + m[1].replace(/;/, ". Still").replace(/_/g, " ").toLowerCase() + ".";
    } else if (/^FACTORY START/.test(t)) {
      p.state = "running";
      p.cur = p.from;
      p.stepAt = Date.now();
      p.started = Date.now();
    } else if (/^FACTORY stopped/.test(t)) {
      p.stopped = true;
    } else if (/^FACTORY RESULT/.test(t)) {
      p.total = p.checks.filter((c) => c.result !== "skip").length;
      p.state = p.stopped ? "error" : p.fails ? "fail" : "pass";
      return settle(true);
    }
    rearm();
  }
  schedule();
}
function rearm() {
  if (!waiter) return;
  clearTimeout(waiter.timer);
  waiter.timer = setTimeout(() => settle(false, new Error("the unit stopped answering")), waiter.idle);
}
function settle(ok, err) {
  schedule();
  const w = waiter;
  if (!w) return;
  waiter = null;
  clearTimeout(w.timer);
  ok ? w.resolve() : w.reject(err);
}

// ---------------------------------------------------------------- running a part
async function runPart(link, p) {
  run.current = p.id;
  p.state = "running";
  schedule();
  const done = new Promise((resolve, reject) => {
    waiter = { resolve, reject, idle: p.kind === "factory" ? FACTORY_IDLE_MS : SELFTEST_IDLE_MS };
    rearm();
  });
  try {
    if (p.kind === "selftest") {
      await link.send(`selftest ${p.cmd} ui\r`);
      // Firmware from before this tab answers with its usage line instead.
      const first = await Promise.race([
        link.waitFor(/^\s*ST\|\w+\|begin|selftest \[all\|audio\|dsp\|echo\|beam\]\s*$|unknown command/, 8000).then((m) => m[0]),
        done.then(() => "ST|done"),
      ]);
      if (!first.startsWith("ST|")) throw new Error("old");
    } else {
      await link.send(`factory from ${p.from} to ${p.to}\r`);
      const first = await Promise.race([link.waitFor(/FACTORY START|usage: factory/, 5000).then((m) => m[0]), done.then(() => "FACTORY START")]);
      if (!first.startsWith("FACTORY START")) throw new Error("old");
    }
    await done;
  } catch (e) {
    if (waiter) settle(true); // drop it
    if (p.state === "running" || p.state === "wait") p.state = "error";
    throw e.message === "timeout" ? new Error("the unit didn't start the test") : e;
  } finally {
    run.current = null;
  }
}

// The factory step list, from the unit itself.
async function factorySteps(link) {
  fcollect = [];
  try {
    await link.send("factory list ui\r");
    const m = await link.waitFor(/FSTEP\|end\|(\d+)\|(\d+)|usage: factory|unknown command/, 4000);
    if (!m[1]) throw new Error("old");
    const steps = fcollect.map((l) => l.split("|")).filter((f) => /^\d+$/.test(f[1]))
      .map((f) => ({ n: +f[1], name: f[2], q: f[3] === "1", prompt: f.slice(4).join("|") }));
    return { steps, n: +m[1], firstGuided: +m[2] };
  } catch (e) {
    throw e.message === "timeout" ? new Error("old") : e;
  } finally {
    fcollect = null;
  }
}

// A stop in the Full test: the page tells you what to do, you press Continue.
function askUser(a) {
  return new Promise((resolve, reject) => {
    run.ask = { ...a, resolve, reject };
    schedule();
  });
}

// What a list of part ids (or "full") becomes: parts with their step ranges, and stops.
function plan(what, fl) {
  const need = what === "full" ? ["prep"] : [];
  const items = [];
  const add = (id, from, to) => items.push({ part: newPart(id, from, to) });
  if (what === "full") {
    const ear = fl.steps.find((s) => s.name === "earpiece")?.n || fl.n;
    items.push({ ask: ASK.prep });
    add("hw", 1, fl.firstGuided);
    for (const id of ["board", "audio", "dsp", "echo", "beam"]) add(id);
    add("hands1", fl.firstGuided + 1, ear);
    items.push({ ask: ASK.hsEcho });
    add("echoHs");
    if (ear < fl.n) add("hands2", ear + 1, fl.n);
  } else {
    for (const id of what) {
      if (id === "hw") add("hw", 1, fl.firstGuided);
      else if (id === "hands") add("hands", fl.firstGuided + 1, fl.n);
      else add(id);
    }
  }
  void need;
  return items;
}

// ---------------------------------------------------------------- run
async function start(what) {
  if (run?.busy) return;
  const out = $("x-msg");
  if (!api.current()) {
    msg(out, "");
    await api.connect();
    if (!api.current()) return msg(out, "Not connected. The bar at the top says what went wrong.", "bad");
  }
  const { link, info } = api.current();
  msg(out, "");
  const wantsFactory = what === "full" || what.includes("hw") || what.includes("hands");
  let fl = null;
  try {
    if (wantsFactory) fl = await factorySteps(link);
  } catch (e) {
    return msg(out, e.message === "old" ? "This unit's firmware doesn't have the page's test hooks yet. Update it on the Update tab first." : "Couldn't read the test steps: " + e.message + ".", e.message === "old" ? "note" : "bad");
  }
  last = loadLast(info.device);
  const items = plan(what, fl);
  run = { suites: {}, order: [], raw: [], started: new Date(), unit: info, busy: true, demo: false, full: what === "full", fsteps: fl?.steps, fn: fl?.n };
  for (const it of items) if (it.part) (run.suites[it.part.id] = it.part), run.order.push(it.part.id);
  startTick();
  setButtons();
  $("x-results").hidden = false;
  draw();
  $("x-now").scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    for (const it of items) {
      if (run.abort) break;
      if (it.ask) await askUser(it.ask);
      else await runPart(link, it.part);
    }
    msg(out, run.abort ? "Stopped. The parts that finished are below." : "");
    saveLast(info.device, run);
  } catch (e) {
    if (e.message === "stop") msg(out, "Stopped. The parts that finished are below.");
    else if (e.message === "old") {
      $("x-results").hidden = true;
      msg(out, "This unit's firmware doesn't have the page's test hooks yet. Update it on the Update tab first.", "note");
    } else msg(out, "Test stopped: " + e.message + ". Check the cable, wake the unit, and run it again.", "bad");
    saveLast(info.device, run);
  } finally {
    run.busy = false;
    run.ask = null;
    run.ended = new Date();
    stopTick();
    setButtons();
    draw();
  }
}
function startTick() {
  clearInterval(tick);
  tick = setInterval(schedule, 1000);
}
function stopTick() {
  clearInterval(tick);
  tick = null;
}
function setButtons() {
  const busy = !!run?.busy;
  for (const b of document.querySelectorAll("#p-tests [data-run]")) b.disabled = busy;
  $("x-demo").disabled = busy;
  $("x-save").disabled = $("x-copy").disabled = $("x-pdf").disabled = busy || !run;
}
function msg(el, text, kind = "") {
  el.className = "msg " + kind;
  el.textContent = text;
}

// Buttons on the "now" card.
async function act(what) {
  if (!run?.busy) return;
  const link = run.demo ? null : api.current()?.link;
  const p = run.current && run.suites[run.current];
  if (what === "continue" && run.ask) {
    const a = run.ask;
    run.ask = null;
    a.resolve();
  } else if (what === "stop") {
    run.abort = true;
    if (run.ask) {
      const a = run.ask;
      run.ask = null;
      a.reject(new Error("stop"));
    } else if (p?.kind === "factory") await link?.send("factory stop\r").catch(() => {});
    if (run.demo) run.demoStop = true;
  } else if (["yes", "no", "skip"].includes(what) && p?.kind === "factory") {
    if (run.demo) run.demoAnswer = what;
    else await link?.send(what + "\r").catch(() => {});
  }
  schedule();
}

// ---------------------------------------------------------------- drawing
let pending = false;
function schedule() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    draw();
  });
}
const fmt = (v, unit) => {
  if (!Number.isFinite(v)) return "–";
  const a = Math.abs(v);
  const d = unit === "us" || unit === "ms" || unit === "frames" || unit === "deg" || unit === "%" || unit === "" ? 0 : a >= 20 ? 1 : 2;
  const s = (v < 0 ? "−" : "") + String(parseFloat(a.toFixed(d)));
  if (unit === "deg" && v > 0) return "+" + s + "°";
  const u = { us: " µs", deg: "°", "%": " %", frames: v === 1 ? " frame" : " frames", "": "" }[unit] ?? " " + unit;
  return s + u;
};
const signed = (v, unit) => (v > 0 ? "+" : "") + fmt(v, unit);

// A reading against its pass range: the range shaded, the limit(s) as
// ticks, the reading as a mark (teal ok, red fail), last run as a ring.
function gauge(c, prev) {
  const { v, lo, hi } = c;
  if (!Number.isFinite(v)) return "";
  if (!Number.isFinite(lo) && !Number.isFinite(hi)) return ""; // nothing to measure against
  if (Number.isFinite(lo) && Number.isFinite(hi) && lo === hi) return ""; // exact target: the text says it
  let a, b;
  if (c.unit === "us" || c.unit === "%" || c.unit === "ms" || (c.unit === "" && !Number.isFinite(lo))) {
    a = 0;
    b = Math.max(hi || 0, v, prev ?? 0) * 1.15 || 1;
  } else {
    const pts = [v, lo, hi, prev].filter(Number.isFinite);
    a = Math.min(...pts);
    b = Math.max(...pts);
    const pad = Math.max(1, (b - a) * 0.35);
    a -= pad;
    b += pad;
  }
  const x = (t) => Math.max(0, Math.min(100, ((t - a) / (b - a)) * 100));
  const zl = Number.isFinite(lo) ? x(lo) : 0, zr = Number.isFinite(hi) ? x(hi) : 100;
  let h = `<div class="gz" role="img" aria-label="${esc(fmt(v, c.unit))}, pass ${Number.isFinite(lo) ? "from " + esc(fmt(lo, c.unit)) : ""} ${Number.isFinite(hi) ? "up to " + esc(fmt(hi, c.unit)) : ""}">`;
  h += `<i class="zone" style="left:${zl}%;width:${Math.max(0, zr - zl)}%"></i>`;
  if (Number.isFinite(lo)) h += `<i class="lim" style="left:${zl}%"></i>`;
  if (Number.isFinite(hi)) h += `<i class="lim" style="left:${zr}%"></i>`;
  if (Number.isFinite(prev)) h += `<i class="prev" style="left:${x(prev)}%" title="last run ${esc(fmt(prev, c.unit))}"></i>`;
  h += `<i class="mark ${c.result === "fail" ? "bad" : ""}" style="left:${x(v)}%"></i></div>`;
  return h;
}
function limitText(c) {
  const { lo, hi, unit } = c;
  if (Number.isFinite(lo) && Number.isFinite(hi)) return lo === hi ? `want ${fmt(lo, unit)}` : `${fmt(lo, unit).replace(/ .*/, "")} to ${hi > 0 ? "+" : ""}${fmt(hi, unit)}`;
  if (Number.isFinite(hi)) return unit === "us" ? `budget ${fmt(hi, unit)}` : `at most ${fmt(hi, unit)}`;
  if (Number.isFinite(lo)) return `at least ${fmt(lo, unit)}`;
  return "";
}
function delta(c, prev) {
  if (!Number.isFinite(prev) || !Number.isFinite(c.v)) return "";
  const d = c.v - prev;
  if (c.unit === "us") {
    const pct = prev > 0 ? (d / prev) * 100 : 0;
    if (Math.abs(pct) < 10 || Math.abs(d) < 5) return "";
    return `<span class="dl ${pct > 0 ? "worse" : ""}">${pct > 0 ? "+" : "−"}${Math.abs(pct).toFixed(0)} % vs last run</span>`;
  }
  if (Math.abs(d) < 0.5) return "";
  return `<span class="dl">${signed(d, c.unit)} vs last run</span>`;
}
const ICON = { pass: "✓", fail: "✕", skip: "–" };
function row(s, c, label) {
  const prev = last?.vals?.[s.id + "|" + c.name];
  const has = Number.isFinite(c.v) || Number.isFinite(c.lo) || Number.isFinite(c.hi);
  const val = c.result === "skip" || !has ? "" : `<div class="xv"><b>${esc(fmt(c.v, c.unit))}</b> <span>${esc(limitText(c))}</span> ${delta(c, prev)}</div>`;
  return `<div class="xr ${c.result}"><span class="xi" aria-label="${c.result}">${ICON[c.result] || "?"}</span>
    <div class="xn"><b>${esc(label || c.name)}</b><small>${esc(c.detail)}</small></div>
    <div class="xg">${val}${gauge(c, prev)}</div></div>`;
}

function suiteTile(s) {
  const expected = (s.kind === "factory" ? s.expected : last?.counts?.[s.id] || s.expected) || 1;
  const n = s.checks.length;
  const pct = s.state === "pass" || s.state === "fail" || s.state === "skip" ? 100 : Math.min(95, (n / expected) * 100);
  const sk = s.checks.filter((c) => c.result === "skip").length;
  const word = { wait: "Waiting", running: `Running… ${n} of ${s.kind === "factory" ? "" : "~"}${expected}`, pass: `Passed, ${s.total} check${s.total === 1 ? "" : "s"}${sk ? `, ${sk} skipped` : ""}`, fail: `${s.fails} of ${s.total} failed`, skip: "Skipped", error: "Stopped" }[s.state];
  return `<div class="tile ${s.state}"><div class="th"><b>${esc(s.title)}</b><span class="pill ${s.state}">${esc(word)}</span></div>
    <div class="tb"><i style="width:${pct}%"></i></div></div>`;
}

function drawRouting(s) {
  // "cave line > radio": rows are inputs, columns outputs, in the order sent.
  const ins = [], outs = [], cell = {};
  for (const c of s.checks) {
    const [a, b] = c.name.split(" > ");
    if (!ins.includes(a)) ins.push(a);
    if (!outs.includes(b)) outs.push(b);
    cell[a + ">" + b] = c;
  }
  let h = `<div class="mx-wrap"><table class="mx"><thead><tr><th>Input ↓ &nbsp; Output →</th>${outs.map((o) => `<th>${esc(o)}</th>`).join("")}</tr></thead><tbody>`;
  for (const a of ins) {
    h += `<tr><th>${esc(a)}</th>`;
    for (const b of outs) {
      const c = cell[a + ">" + b];
      if (!c) { h += "<td></td>"; continue; }
      const should = Number.isFinite(c.lo);
      const cls = (should ? "on" : "off") + (c.result === "fail" ? " bad" : "");
      const txt = c.v <= -99 ? "–" : c.v.toFixed(0);
      h += `<td class="${cls}" title="${esc(a)} → ${esc(b)}: ${esc(c.detail)}">${c.result === "fail" ? "! " : ""}${esc(txt)}</td>`;
    }
    h += "</tr>";
  }
  h += `</tbody></table></div><div class="mxkey"><span><i class="on"></i>Reaches it, as it should (dBFS)</span><span><i class="off"></i>Kept out, as it should</span><span><i class="bad"></i>Wrong</span></div>`;
  return h;
}

function drawBlocks(s) {
  const groups = new Map();
  for (const c of s.checks) {
    const i = c.name.indexOf(": ");
    const g = i < 0 ? c.name : c.name.slice(0, i);
    const label = i < 0 ? "" : c.name.slice(i + 2);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push([c, label]);
  }
  let h = `<div class="xgroups">`;
  for (const [g, list] of groups) {
    const [title, note] = GROUPS[g] || [g, ""];
    const bad = list.filter(([c]) => c.result === "fail").length;
    h += `<section class="xgrp ${bad ? "bad" : ""}"><h4>${esc(title)} <span class="pill ${bad ? "fail" : "pass"}">${bad ? bad + " failed" : "ok"}</span></h4>${note ? `<p>${esc(note)}</p>` : ""}`;
    if (g === "voice band filter") h += bandChart(list.map(([c]) => c));
    h += list.map(([c, label]) => row(s, c, label || c.name)).join("") + `</section>`;
  }
  h += `</div>`;
  if (s.prof.length) h += profChart(s.prof);
  return h;
}

// The send filter's four test tones on a log-frequency plot: each tone's
// allowed window shaded, the measured level as a dot.
function bandChart(list) {
  const W = 320, H = 130, L = 34, R = 8, T = 8, B = 22;
  const pts = list.map((c) => ({ hz: parseFloat(c.name.match(/([\d.]+) Hz/)?.[1]), c })).filter((p) => p.hz);
  if (!pts.length) return "";
  const fx = (hz) => L + ((Math.log10(hz) - 2) / (Math.log10(8000) - 2)) * (W - L - R);
  const lo = -30, hiDb = 5;
  const fy = (db) => T + ((hiDb - Math.max(lo, Math.min(hiDb, db))) / (hiDb - lo)) * (H - T - B);
  let s = `<svg class="band" viewBox="0 0 ${W} ${H}" role="img" aria-label="Voice band filter response at ${pts.map((p) => p.hz + " Hz").join(", ")}">`;
  for (const db of [0, -10, -20, -30]) s += `<line x1="${L}" x2="${W - R}" y1="${fy(db)}" y2="${fy(db)}" class="grid"/><text x="${L - 4}" y="${fy(db) + 4}" text-anchor="end">${db}</text>`;
  for (const hz of [100, 300, 1000, 3400, 8000]) s += `<text x="${fx(hz)}" y="${H - 6}" text-anchor="middle">${hz >= 1000 ? hz / 1000 + "k" : hz}</text>`;
  s += `<rect x="${fx(300)}" y="${T}" width="${fx(3400) - fx(300)}" height="${H - T - B}" class="pass"/>`;
  for (const { hz, c } of pts) {
    const top = fy(Number.isFinite(c.hi) ? c.hi : hiDb), bot = fy(Number.isFinite(c.lo) ? c.lo : lo);
    s += `<rect x="${fx(hz) - 7}" y="${top}" width="14" height="${Math.max(2, bot - top)}" rx="3" class="win"/>`;
  }
  s += `<polyline class="resp" points="${pts.map(({ hz, c }) => fx(hz) + "," + fy(c.v)).join(" ")}"/>`;
  for (const { hz, c } of pts) s += `<circle cx="${fx(hz)}" cy="${fy(c.v)}" r="4.5" class="${c.result === "fail" ? "bad" : "ok"}"><title>${hz} Hz: ${c.v.toFixed(1)} dB</title></circle>`;
  s += `<text x="${(fx(300) + fx(3400)) / 2}" y="${T + 12}" text-anchor="middle" class="lab">voice band</text>`;
  return s + `</svg><div class="bandkey">Shaded boxes: where each test tone must land. Dots: measured. Horizontal: Hz, vertical: dB.</div>`;
}

// Where each 10 ms audio block's time goes (live, average of the last 100).
function profChart(prof) {
  const mhz = prof.find((p) => p.group === "cpu")?.us;
  const blocks = prof.filter((p) => p.group === "block" && p.us > 0).sort((a, b) => b.us - a.us);
  const mix = prof.filter((p) => p.group === "mix");
  const total = blocks.reduce((t, p) => t + (p.name.includes("core 0") ? 0 : p.us), 0);
  const max = Math.max(1, ...blocks.map((p) => p.us));
  let h = `<section class="xgrp prof"><h4>Where each 10 ms block goes <span class="pill">${mhz ? mhz + " MHz" : ""}</span></h4>
    <p>Live audio task, average of the last 100 blocks. Core 1 adds up to <b>${(total / 1000).toFixed(2)} ms</b> of the 10 ms (${(total / 100).toFixed(0)} %); a block over 7 ms makes the echo cancellers skip learning.</p>
    <div class="budget" role="img" aria-label="${(total / 100).toFixed(0)} percent of the block used"><i style="width:${Math.min(100, total / 100)}%"></i><b style="left:70%"></b><span style="left:70%">7 ms</span></div>
    <div class="pbars">`;
  for (const p of blocks) {
    h += `<span class="pl">${esc(p.name)}</span><span class="pb"><i style="width:${(p.us / max) * 100}%"></i></span><span class="pv">${p.us} µs</span>`;
  }
  h += `</div>`;
  if (mix.length) h += `<p class="small">Inside the mix loop: ${mix.map((m) => `${esc(m.name)} ${m.us} µs`).join(", ")}.</p>`;
  return h + `</section>`;
}

function drawEcho(s) {
  return `<div class="xlist">${s.checks.map((c) => row(s, c)).join("")}</div>
    <p class="small">The figure is how far below what we sent the echo ends up: what the line or earpiece already loses on the way back, plus what the canceller removes.</p>`;
}

// The beam as seen from above: the box front at the bottom, mics A and B on
// it, the five beams fanned out, the one it chose lit, the speaker on the right.
// Mic A is on the speaker (right) side: Sam's `selftest beam`, 2026-12-19,
// beam -60 = toward A. So negative angles are drawn to the right.
function drawBeam(s) {
  if (s.checks.some((c) => c.name === "mic C hears it")) return drawBeam3(s);
  const by = (n) => s.checks.find((c) => c.name === n);
  const ang = by("beam turns to the speaker side");
  const W = 300, H = 170, cx = W / 2, cy = 140, r = 110;
  let svg = `<svg class="beamdial" viewBox="0 0 ${W} ${H}" role="img" aria-label="Beam ${ang ? ang.v + " degrees" : "not measured"}">`;
  for (const a of [-60, -30, 0, 30, 60]) {
    const t = (a * Math.PI) / 180, x = cx - Math.sin(t) * r, y = cy - Math.cos(t) * r;
    const on = ang && Number.isFinite(ang.v) && Math.round(ang.v) === a;
    svg += `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" class="${on ? (ang.result === "fail" ? "bon bad" : "bon") : "boff"}"/>`;
    svg += `<text x="${cx - Math.sin(t) * (r + 14)}" y="${cy - Math.cos(t) * (r + 14) + 4}" text-anchor="middle">${a > 0 ? "+" : ""}${a}°</text>`;
  }
  svg += `<rect x="${cx - 60}" y="${cy}" width="120" height="14" rx="3" class="box"/>`;
  svg += `<circle cx="${cx - 21}" cy="${cy + 7}" r="5" class="mic"/><circle cx="${cx + 21}" cy="${cy + 7}" r="5" class="mic"/>`;
  svg += `<text x="${cx - 21}" y="${cy - 8}" text-anchor="middle" class="lab">B</text><text x="${cx + 21}" y="${cy - 8}" text-anchor="middle" class="lab">A</text>`;
  svg += `<text x="${W - 6}" y="${cy + 12}" text-anchor="end" class="lab">speaker side →</text>`;
  svg += `</svg>`;
  let side = "";
  if (ang && Number.isFinite(ang.v)) {
    if (ang.v === 60) side = "The beam turned toward mic B, but mic A should be on the speaker side: are the mic cables swapped on this unit?";
    else if (ang.v === -60) side = "The beam turned toward mic A, on the speaker side, as it should.";
    else side = "The beam didn't turn to the speaker.";
  }
  const rest = s.checks.filter((c) => c !== ang);
  return `<div class="beamwrap"><div>${svg}<p class="small">${esc(side)}</p></div><div class="xlist">${rest.map((c) => row(s, c)).join("")}${ang ? row(s, ang) : ""}</div></div>`;
}

// The Echo Phone's three mics from above: A by the logo, C left, B right, the speaker below
// them. Beams every 45 degrees, 0 to the right, counted up to the left (audio/mic_beam3.h).
function drawBeam3(s) {
  const ang = s.checks.find((c) => c.name === "beam: where it turned");
  const cx = 150, cy = 100, r = 72, at = (a, d) => [cx + Math.cos((a * Math.PI) / 180) * d, cy - Math.sin((a * Math.PI) / 180) * d];
  let svg = `<svg class="beamdial" viewBox="0 0 300 200" role="img" aria-label="Beam ${ang ? ang.v + " degrees" : "not measured"}">`;
  for (let a = 0; a < 360; a += 45) {
    const [x1, y1] = at(a, 38), [x, y] = at(a, r), [tx, ty] = at(a, r + 16);
    svg += `<line x1="${x1}" y1="${y1}" x2="${x}" y2="${y}" class="${ang && Math.round(ang.v) === a ? "bon" : "boff"}"/><text x="${tx}" y="${ty + 4}" text-anchor="middle">${a}°</text>`;
  }
  for (const [n, x, y] of [["A", 0, -15], ["B", 18, 11], ["C", -18, 11]])
    svg += `<circle cx="${cx + x}" cy="${cy + y}" r="5" class="mic"/><text x="${cx + x}" y="${cy + y + (y < 0 ? -9 : 18)}" text-anchor="middle" class="lab">${n}</text>`;
  svg += `</svg>`;
  return `<div class="beamwrap"><div>${svg}<p class="small">Seen from above, mic A by the logo. Which way it should turn on a Phone hasn't been set yet.</p></div><div class="xlist">${s.checks.map((c) => row(s, c)).join("")}</div></div>`;
}

// A factory part's steps, one row each.
function drawFactory(s) {
  const rows = s.checks.map((c) => row(s, c)).join("");
  const left = s.state === "running" && s.cur ? s.to - s.cur + 1 : 0;
  return `<div class="xlist">${rows || '<div class="empty">No steps finished yet.</div>'}</div>${left > 0 ? `<p class="small">${left} more step${left > 1 ? "s" : ""} to go in this part.</p>` : ""}`;
}

// The card on top while a test runs: what is happening, what to do.
function drawNow() {
  const el = $("x-now");
  if (!run?.busy) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const stopBtn = `<button data-act="stop" class="quiet">Stop the test</button>`;
  if (run.ask) {
    el.innerHTML = `<div class="nk">Before the next part</div><h3>${esc(run.ask.title)}</h3><div class="nt">${run.ask.html}</div>
      <div class="nb"><button class="go" data-act="continue">Continue</button>${stopBtn}</div>`;
    return;
  }
  const p = run.current && run.suites[run.current];
  const idx = run.order.indexOf(run.current) + 1;
  const partLine = p ? `Part ${idx} of ${run.order.length}: ${esc(p.title)}` : "";
  if (!p) {
    el.innerHTML = `<div class="nk">${partLine}</div><h3>Starting…</h3>`;
    return;
  }
  if (p.kind === "selftest") {
    const def = PARTS[p.id];
    el.innerHTML = `<div class="nk">${partLine}</div><h3><span class="spin" aria-hidden="true"></span>Testing… no action needed from you</h3>
      <p class="nt">${esc(def.what)}</p>${def.warn ? `<p class="nw">${esc(def.warn)}</p>` : ""}<div class="nb">${stopBtn}</div>`;
    return;
  }
  // Factory step.
  const step = run.fsteps?.find((x) => x.n === p.cur) || null;
  const name = step ? FNAME[step.name] || step.name : "";
  const guided = !!(p.prompt || step?.prompt);
  const q = !!step?.q;
  const of = run.fn ? ` · step ${p.cur} of ${run.fn}` : "";
  let body;
  if (!guided) {
    body = `<h3><span class="spin" aria-hidden="true"></span>${esc(FDOING[step?.name] || "Checking " + name)}</h3><p class="nt">Automatic, no action needed from you.</p>`;
  } else {
    const text = (p.prompt || step.prompt).replace(/\s*RING = yes, PTT = no\s*$/, "");
    const limit = q ? 60 : 120;
    const left = Math.max(0, limit - Math.floor((Date.now() - (p.stepAt || Date.now())) / 1000));
    body = `<h3 class="big">${esc(text)}</h3>${p.hint ? `<p class="nw">${esc(p.hint)}</p>` : ""}
      <div class="cd"><i style="width:${(left / limit) * 100}%"></i></div><p class="nt small">${left} s left${q ? ". Ring on the unit = yes, PTT = no." : ", then this step fails."}</p>`;
  }
  const answers = q ? `<button class="go" data-act="yes">Yes</button><button class="no" data-act="no">No</button>` : "";
  el.innerHTML = `<div class="nk">${partLine}${of}${name ? " · " + esc(name) : ""}</div>${body}
    <div class="nb">${answers}<button data-act="skip">Skip this step</button>${stopBtn}</div>`;
}

function draw() {
  if (!run) return;
  drawNow();
  const list = run.order.map((id) => run.suites[id]).filter(Boolean);
  $("x-tiles").innerHTML = list.map(suiteTile).join("");
  // A finished part's own totals count, so the heading always adds up to the
  // tiles, even if some results never reached the page.
  const checks = list.reduce((t, s) => t + Math.max(s.total, s.checks.filter((c) => c.result !== "skip").length), 0);
  const fails = list.reduce((t, s) => t + Math.max(s.fails, s.checks.filter((c) => c.result === "fail").length), 0);
  const skips = list.reduce((t, s) => t + s.checks.filter((c) => c.result === "skip").length, 0);
  const err = list.some((s) => s.state === "error" || s.state === "wait");
  let verdict, cls;
  if (run.busy) (verdict = `Testing… ${checks} checks so far${fails ? `, ${fails} failed` : ""}`), (cls = "running");
  else if (err) (verdict = `Stopped early: ${checks} checks ran, ${fails} failed`), (cls = "fail");
  else if (fails) (verdict = `${fails} of ${checks} checks failed`), (cls = "fail");
  else (verdict = `All ${checks} checks passed`), (cls = "pass");
  if (!run.busy && skips) verdict += `, ${skips} skipped`;
  const when = run.ended || run.started;
  $("x-verdict").className = "panel verdict " + cls;
  $("x-verdict").innerHTML = `<span class="vi">${cls === "pass" ? "✓" : cls === "fail" ? "✕" : "…"}</span><div><b>${esc(verdict)}</b>
    <small>${run.demo ? '<span class="sample">SAMPLE DATA</span> ' : ""}${esc(run.unit?.device || "")}${run.unit?.date ? ", firmware " + esc(run.unit.date) : ""} · ${esc(when.toLocaleString())}${last?.at ? " · compared with the run of " + esc(new Date(last.at).toLocaleString()) : " · no earlier run on this computer to compare with"}</small></div>`;
  let h = "";
  for (const s of list) {
    const lost = s.kind === "selftest" ? s.total - s.checks.filter((c) => c.result !== "skip").length : 0;
    if (!s.checks.length && !s.prof.length && lost <= 0) continue;
    h += `<section class="panel card xsuite" aria-labelledby="xs-${s.id}"><h3 id="xs-${s.id}">${esc(s.title)}</h3><p class="small">${esc(s.what)}</p>`;
    if (s.kind === "factory") h += drawFactory(s);
    else if (s.cmd === "audio") h += drawRouting(s);
    else if (s.cmd === "dsp" || s.cmd === "board") h += drawBlocks(s);
    else if (s.cmd === "beam" && !s.checks.every((c) => c.result === "skip")) h += drawBeam(s);
    else if (s.cmd === "echo") h += drawEcho(s);
    else h += `<div class="xlist">${s.checks.map((c) => row(s, c)).join("")}</div>`;
    if (lost > 0) h += `<p class="small">${lost} of this part's ${s.total} results didn't reach the page. Run the part again to see them.</p>`;
    h += `</section>`;
  }
  $("x-detail").innerHTML = h;
}

// ---------------------------------------------------------------- report
function reportText() {
  const lines = [`Echo test, ${run.unit?.device || ""} firmware ${run.unit?.date || ""} ${run.unit?.time || ""}, ${run.started.toISOString()}${run.demo ? " (SAMPLE DATA)" : ""}`];
  return lines.concat(run.raw.filter((l) => !l.startsWith("ST|") && !l.startsWith("FSTEP|"))).join("\n") + "\n";
}
function saveReport() {
  if (!run) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([reportText()], { type: "text/plain" }));
  a.download = `echo-test-${run.unit?.device || "unit"}-${stamp()}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
// The results as a PDF: the browser's print dialog, "Save as PDF", with a
// print style (index.html) that keeps only the results, on white.
function savePdf() {
  if (!run) return;
  const when = run.ended || run.started;
  $("x-printline").textContent = `${run.unit?.device || "unit"}${run.unit?.hwserial ? `, Rev ${run.unit.hwrev}, serial ${sn(idOf(run.unit)?.type, run.unit.hwserial)}` : ""}${run.unit?.date ? ", firmware " + run.unit.date + " " + (run.unit.time || "") : ""} · tested ${when.toLocaleString()}${run.demo ? " · SAMPLE DATA" : ""}`;
  const title = document.title;
  document.title = `echo-test-${run.unit?.device || "unit"}-${stamp()}`;  // the PDF's file name
  window.print();
  setTimeout(() => (document.title = title), 1000);
}
async function copyReport() {
  if (!run) return;
  try {
    await navigator.clipboard.writeText(reportText());
    msg($("x-msg"), "Copied the console text of this run.", "ok");
  } catch {
    msg($("x-msg"), "Couldn't copy here; use Save instead.", "bad");
  }
}

// ---------------------------------------------------------------- sample data
// The Bridge's factory steps as its firmware lists them (for the sample run).
const DEMO_STEPS = [
  ["chips", 0, ""], ["power", 0, ""], ["codecs", 0, ""], ["speaker>mics", 0, ""], ["cave line open", 0, ""], ["ring out", 0, ""], ["flash log", 0, ""],
  ["btn spk up", 0, "Press SPEAKER VOLUME UP"], ["btn spk down", 0, "Press SPEAKER VOLUME DOWN"], ["btn hs up", 0, "Press HEADSET VOLUME UP"],
  ["btn hs down", 0, "Press HEADSET VOLUME DOWN"], ["btn ring", 0, "Press RING"], ["btn ptt", 0, "Press PTT"],
  ["leds", 1, "All 48 LEDs cycle red, green, blue, white. Every LED, every colour? RING = yes, PTT = no"],
  ["speaker sound", 1, "Listen to the speaker (low, mid, high tones). Clean, no rattle? RING = yes, PTT = no"],
  ["headset in", 0, "Plug in the headset"], ["headset ptt", 0, "Press the headset's PTT"], ["headset mic", 0, "Talk into the headset mic (no need to press PTT)"],
  ["earpiece", 1, "Listen in the headset earpiece. Clean tone? RING = yes, PTT = no"],
  ["radio in", 0, "Plug in the test radio"], ["radio receive", 0, "Key a second radio and talk"],
  ["radio send", 1, "Listen on the second radio. Hear a tone? RING = yes, PTT = no"], ["cell port", 0, "Plug in the test phone (cell port)"],
  ["cave short", 0, "Short the two cave wires together"],
  ["cave phones", 0, "Plug in the cave wires, with a cave phone on them"], ["ring phone", 1, "Ringing the cave phone every 8 s. Does it ring? RING = yes, PTT = no"],
  ["ring in", 0, "Ring the unit from the cave phone"], ["cave voice", 0, "Talk into the cave phone"],
  ["cave send", 1, "Listen in the cave phone. Hear beeps? RING = yes, PTT = no"],
  ["data link", 0, "Put a second, awake Bridge on the cave wires (SKIP if you have only one)"],
  ["power button", 0, "Short-press the power button"],
].map(([name, q, prompt], i) => ({ n: i + 1, name, q: !!q, prompt }));
const DEMO_DETAIL = {
  chips: "all 7 answer", power: "cell 3987 mV, 81 %, -92 mA, USB in", codecs: "A, B, C set up, 16 kHz clock locked",
  "speaker>mics": "mic A -38.2 dBFS, mic B -40.9, room -71.3 (tone -18 dBFS out, mic gain 16 dB)", "cave line open": "open line, echo -6.1 dB",
  "ring out": "rang 1.5 s, wake latch set and released", "flash log": "log entry written and read back", "headset mic": "loudest -21.4 dBFS",
  "radio receive": "loudest -18.0 dBFS", "cave phones": "phones on the line, echo -31.8 dB", "cave short": "reads shorted, echo -20.4 dB", "data link": "unit 90D4 answered, its signal -47.2 dBFS", "cell port": "phone enumerated us as a headset",
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Plays one factory part: guided steps wait briefly as if done (a question
// waits for an answer on the card, so the buttons can be tried).
async function demoFactory(p) {
  run.current = p.id;
  take(`FACTORY START steps, ${p.to - p.from + 1} steps`);
  for (let n = p.from; n <= p.to && !run.demoStop; n++) {
    const st = DEMO_STEPS[n - 1];
    if (st.prompt) take("FACTORY >> " + st.prompt);
    let res = "PASS", det = DEMO_DETAIL[st.name] || (st.prompt ? "seen" : "ok");
    if (st.q) {
      run.demoAnswer = null;
      for (let i = 0; i < 40 && !run.demoAnswer && !run.demoStop; i++) await wait(100);
      const a = run.demoAnswer || "yes";
      res = a === "no" ? "FAIL" : a === "skip" ? "SKIP" : "PASS";
      det = a === "no" ? "tester said no" : a === "skip" ? "skipped by tester" : "tester said yes";
    } else {
      run.demoAnswer = null;
      for (let i = 0; i < (st.prompt ? 9 : 4) && !run.demoAnswer && !run.demoStop; i++) await wait(100);
      if (run.demoAnswer === "skip") (res = "SKIP"), (det = "skipped by tester");
      if (st.name === "cell port" && !run.demoAnswer) (res = "SKIP"), (det = "skipped by tester");
    }
    if (run.demoStop) break;
    take(`FACTORY step ${n}/${DEMO_STEPS.length} ${st.name}: ${res} (${det})`);
  }
  if (run.demoStop) take("FACTORY stopped by tester");
  take("FACTORY RESULT PASS: demo");
  run.current = null;
}
async function startDemo() {
  if (run?.busy) return;
  last = loadLast("sample");
  const fl = { steps: DEMO_STEPS, n: DEMO_STEPS.length, firstGuided: 7 };
  const items = plan("full", fl);
  run = { suites: {}, order: [], raw: [], started: new Date(), unit: { device: "Echo Bridge V2" }, busy: true, demo: true, full: true, fsteps: DEMO_STEPS, fn: DEMO_STEPS.length };
  for (const it of items) if (it.part) (run.suites[it.part.id] = it.part), run.order.push(it.part.id);
  $("x-results").hidden = false;
  startTick();
  setButtons();
  msg($("x-msg"), "Sample run: made up, nothing is sent to a unit. Try the buttons on the card.", "note");
  draw();
  $("x-now").scrollIntoView({ behavior: "smooth", block: "start" });
  const st = demoLines();
  try {
    for (const it of items) {
      if (run.demoStop) break;
      if (it.ask) {
        await askUser(it.ask);
        continue;
      }
      const p = it.part;
      if (p.kind === "factory") {
        await demoFactory(p);
        continue;
      }
      run.current = p.id;
      for (const l of st[p.id === "echoHs" ? "echoHs" : p.cmd] || []) {
        take(l);
        await wait(l.includes("|begin|") ? 400 : 50);
      }
      run.current = null;
    }
  } catch {}
  run.busy = false;
  run.ask = null;
  run.ended = new Date();
  stopTick();
  saveLast("sample", run); // a second sample run shows the comparison marks
  setButtons();
  draw();
}

// ---------------------------------------------------------------- setup
export function initTests(hooks) {
  api = hooks;
  $("x-suites").innerHTML = LISTED.map((id) => {
    const s = PARTS[id];
    return `<div class="suite"><div><b>${esc(s.title)}</b> <small>${esc(s.time)}</small>
    <p>${esc(s.what)}</p>${s.warn ? `<p class="w">${esc(s.warn)}</p>` : ""}</div><button data-run="${id}">Run</button></div>`;
  }).join("");
  for (const b of document.querySelectorAll("#p-tests [data-run]")) {
    const r = b.dataset.run;
    b.addEventListener("click", () => start(r === "full" ? "full" : r === "quick" ? ["board", "audio", "dsp", "echo", "beam"] : [r]));
  }
  $("x-now").addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (b) act(b.dataset.act);
  });
  $("x-demo").addEventListener("click", startDemo);
  $("x-save").addEventListener("click", saveReport);
  $("x-pdf").addEventListener("click", savePdf);
  $("x-copy").addEventListener("click", copyReport);
  setButtons();
}
export function testsOnLine(line) {
  if (fcollect && /^\s*FSTEP\|/.test(line)) fcollect.push(line.trim());
  if (run?.busy && !run.demo) take(line);
}
export function testsBusy() {
  return !!run?.busy && !run.demo;
}

function demoLines() {
  const G = { board: DEMO_BOARD.trim().split("\n"), audio: [], dsp: [], echo: [], beam: [], echoHs: [] };
  let L = G.audio;
  const ins = ["cave line", "built-in mic", "headset mic", "radio", "phone"], outs = ["cave", "radio", "headset", "speaker", "phone"];
  const want = [[0, 1, 1, 1, 1], [1, 1, 0, 0, 1], [1, 1, 0, 0, 1], [1, 0, 1, 1, 1], [1, 1, 1, 1, 0]];
  L.push("ST|audio|begin|Which outputs each input reaches");
  ins.forEach((a, i) => outs.forEach((b, j) => {
    const w = want[i][j], db = w ? (j === 2 || j === 3 ? -26.1 : -20.1) : -120;
    L.push(`ST|audio|check|pass|${db.toFixed(2)}|${w ? "-32.00" : ""}|${w ? "" : "-60.00"}|dBFS|${a} > ${b}|${w ? "should reach" : "should not reach"}: ${db.toFixed(1)} dBFS`);
  }));
  L.push("ST|audio|end|0|25");
  G.dsp = DEMO_DSP.trim().split("\n");
  L = G.echo;
  L.push("ST|echo|begin|Echo each canceller removes on this unit");
  L.push("ST|echo|check|pass|48.30|35.00||dB|cave line echo|echo comes back 26 dB down, canceller removes 22.3 dB: 48 dB below the send (need 35, first-run)");
  L.push("ST|echo|check|pass|13.90|9.00||dB|speaker echo (speaker -> mic A)|echo 29 dB over the mic\'s hiss (-75 dBFS); canceller removes 13.9 dB (need 9, first-run)");
  L.push("ST|echo|end|0|2");
  G.echoHs = [
    "ST|echo|begin|Echo each canceller removes on this unit",
    "ST|echo|check|pass|51.20|35.00||dB|cave line echo|echo comes back 26 dB down, canceller removes 25.2 dB: 51 dB below the send (need 35, first-run)",
    "ST|echo|check|pass|18.40|15.00||dB|headset echo (earpiece -> mic)|echo 27 dB over the mic's hiss (-71 dBFS); canceller removes 18.4 dB (need 15, first-run)",
    "ST|echo|end|0|2",
  ];
  L = G.beam;
  L.push("ST|beam|begin|Own speaker as an off-axis talker");
  L.push("ST|beam|check|pass|-31.40|-65.00||dBFS|mic A hears it|-31.4 dBFS (need > -65)");
  L.push("ST|beam|check|pass|-28.90|-65.00||dBFS|mic B hears it|-28.9 dBFS (need > -65)");
  L.push("ST|beam|check|pass|-2.50|-12.00|12.00|dB|mics A and B match|A is -2.5 dB from B (need within 12)");
  L.push("ST|beam|check|pass|-60.00|-60.00|-60.00|deg|beam turns to the speaker side|beam -60 deg (speaker is on mic A's side), spread 5.1 dB");
  L.push("ST|beam|end|0|4");
  return G;
}
const DEMO_BOARD = `
ST|board|begin|Chips, settings and the processor
ST|board|check|pass|||||chips: codec A (headset, radio)|answers at 0x52 on the main bus
ST|board|check|pass|||||chips: codec B (cave line)|answers at 0x51 on the main bus
ST|board|check|pass|||||chips: codec C (built-in mics)|answers at 0x53 on the main bus
ST|board|check|pass|||||chips: keypad/expander|answers at 0x34 on the main bus
ST|board|check|pass|||||chips: fuel gauge|answers at 0x55 on the main bus
ST|board|check|pass|||||chips: charger|answers at 0x6A on the main bus
ST|board|check|pass|||||chips: LED driver|answers at 0x40 on the LED bus
ST|board|check|pass|||||codec A: set up and running|TDM setup in place, mode 7 (7 = running), bus rate code 20 (want 20), ratio 256
ST|board|check|pass|||||codec A: no clock errors|clock error flags 00 00 (want 00 00; first run)
ST|board|check|pass|41.00|||regs|codec A: registers read back|all 41 we wrote read back the same
ST|board|check|pass|||||codec B: set up and running|TDM setup in place, mode 7 (7 = running), bus rate code 20 (want 20), ratio 256
ST|board|check|pass|||||codec B: no clock errors|clock error flags 00 00 (want 00 00; first run)
ST|board|check|pass|33.00|||regs|codec B: registers read back|all 33 we wrote read back the same
ST|board|check|pass|||||codec C: set up and running|TDM setup in place, mode 7 (7 = running), bus rate code 20 (want 20), ratio 256
ST|board|check|pass|||||codec C: no clock errors|clock error flags 00 00 (want 00 00; first run)
ST|board|check|pass|30.00|||regs|codec C: registers read back|all 30 we wrote read back the same
ST|board|check|pass|22.00|||regs|keypad: setup reads back|all 22 (pins, pulls, interrupts, outputs) as set
ST|board|check|pass|||||LED driver: setup reads back|all 7 (enable, lines, currents, brightness) as set
ST|board|check|pass|||||charger: watchdog off|IC_CTRL 03 (watchdog bits 3 = off; on, it resets every setting after 160 s)
ST|board|check|pass|2800.00|||mV|charger: battery limits|discharge limit 3 A (want 3 A), cutoff 2800 mV (want 2800, or 2000 during a ring)
ST|board|check|pass|500.00|500.00|500.00|mA|charger: charge current|500 mA (want 500)
ST|board|check|pass|4200.00|4100.00|4200.00|mV|charger: charge voltage|4200 mV (want 4200, or 4100 for top-ups)
ST|board|check|pass|||||charger: battery temperature|thermistor check on, zone normal
ST|board|check|pass|||||charger: button setup|SHIP_RST 03 (want 03: button wakes, long press does nothing)
ST|board|check|pass|||||charger: no faults now|USB in, charging (CC), battery OK; before this boot: no cut
ST|board|check|pass|3450.00|||mAh|fuel gauge: set up|started, cell settings loaded, design capacity 3450 mAh (want 3450)
ST|board|check|pass|||||fuel gauge: battery detected|flags 0188 (BAT_DET set)
ST|board|check|pass|3921.00|3000.00|4250.00|mV|fuel gauge: cell|3921 mV, 71 %, 212 mA
ST|board|check|pass|27.40|0.00|60.00|°C|fuel gauge: board temperature|27.4 °C (want 0-60)
ST|board|check|pass|3310.00|1500.00|4000.00|mAh|fuel gauge: learned capacity|full charge 3310 mAh, health 96 % (want 1500-4000; first run)
ST|board|check|pass|61.00|16.00||KB|memory: internal RAM|84 KB free now, lowest ever 61 KB, biggest block 40 KB (want lowest >= 16, block >= 8; first run)
ST|board|check|pass|2.00|||MB|memory: PSRAM|2.0 MB, 1790 KB free
ST|board|check|pass|980.00|512.00||B|memory: task stacks|least ever free: audio 1210 B, speaker canceller 980 B, main 3400 B (want >= 512)
ST|board|check|pass|||||flash: firmware|running from app0, flashed by cable
ST|board|check|pass|||||flash: voice prompts|prompt image found and checked
ST|board|check|pass|46.00||80.00|°C|processor: temperature|46 °C inside the chip (want < 80), 240 MHz
ST|board|check|pass|512.00|||s|processor: last restart|USB (flashing), up 512 s
ST|board|end|0|37
`;

const DEMO_DSP = `
ST|dsp|begin|Each audio block on known signals
ST|dsp|check|pass|38.74|25.00||dB|echo canceller: learns the echo|38.7 dB of echo removed after 2 s (need 25)
ST|dsp|check|pass|38.47|15.00||dB|echo canceller: double talk|38.5 dB removed while both talk (need 15)
ST|dsp|check|pass|38.69|25.00||dB|echo canceller: after double talk|38.7 dB removed (need 25)
ST|dsp|check|pass|46.42|25.00||dB|echo canceller: echo path changes|46.4 dB removed 1.5 s after the change (need 25)
ST|dsp|check|pass|612.00||1500.00|us|echo canceller: time (adapting)|612 us (budget 1500)
ST|dsp|check|pass|-0.20|-0.30|0.30|dB|resample in: 1 kHz level|-0.20 dB
ST|dsp|check|pass|-0.21|-0.50|0.50|dB|resample in: 6 kHz level|-0.21 dB
ST|dsp|check|pass|-88.83||-50.00|dB|resample in: 10 kHz kept out|-88.83 dB
ST|dsp|check|pass|-68.66||-65.00|dB|resample in: 19 kHz (modem) out|-68.66 dB
ST|dsp|check|pass|141.00||250.00|us|resample in: time per input|141 us (budget 250)
ST|dsp|check|pass|-0.20|-0.30|0.30|dB|resample out: 1 kHz level|-0.20 dB (want +-0.3)
ST|dsp|check|pass|-56.13||-50.00|dB|resample out: 1 kHz, image at 15 kHz|-56 dB (need < -50)
ST|dsp|check|pass|-0.21|-0.50|0.50|dB|resample out: 6 kHz level|-0.21 dB (want +-0.5)
ST|dsp|check|pass|-85.94||-50.00|dB|resample out: 6 kHz, image at 10 kHz|-86 dB (need < -50)
ST|dsp|check|pass|118.00||250.00|us|resample out: time per output|118 us (budget 250)
ST|dsp|check|pass|-60.00|-60.00|-60.00|deg|beam: talker at -50 deg|beam -60 (want -60), spread 3.9 dB, mic B matched +3.1 dB (want +3.1)
ST|dsp|check|pass|0.00|0.00|0.00|deg|beam: talker at +0 deg|beam +0 (want +0), spread 6.0 dB, mic B matched +3.1 dB (want +3.1)
ST|dsp|check|pass|60.00|60.00|60.00|deg|beam: talker at +60 deg|beam +60 (want +60), spread 3.9 dB, mic B matched +3.1 dB (want +3.1)
ST|dsp|check|pass|352.00||600.00|us|beam: time while steering|352 us (budget 600)
ST|dsp|check|pass|131.00||250.00|us|beam: time, beam only|131 us (budget 250)
ST|dsp|check|pass|0.00||0.00||squeal: ignores noise|0 false detections in 2 s
ST|dsp|check|pass|410.00||600.00|ms|squeal: catches 2 kHz squeal|caught after 410 ms, notch at 2000 Hz, squeal 44 dB down (need < 600 ms, 2000 +-60, 10 dB)
ST|dsp|check|pass|151.00||250.00|us|squeal: time per suppressor|151 us (budget 250)
ST|dsp|check|pass|-6.02||-6.02|dBFS|limiter: holds the ceiling|0 dBFS in, peak out -6.02 dBFS (ceiling -6.02)
ST|dsp|check|pass|0.00|-0.09||dB|limiter: lets go after|quiet signal at +0.00 dB after 0.5 s
ST|dsp|check|pass|-20.00|-22.00|-18.00|dBFS|leveller: brings speech up|-40 dBFS speech out at -20.0 dBFS after 3 s (want -20 +-2), gaps moved it 0.00 dB
ST|dsp|check|pass|0.00||1.00|dB|leveller: ignores a click|a 20 ms click moved it 0.0 dB (want < 1)
ST|dsp|check|pass|-15.13||-14.50|dBFS|leveller: turns loud speech down|-3 dBFS in, -15.1 dBFS out after 120 ms (want < -14.5: its -12 dB floor)
ST|dsp|check|pass|0.00||1.00|dB|leveller: leaves line hiss alone|10 s of -46 dBFS open-line hiss turned it up 0.0 dB (want < 1)
ST|dsp|check|pass|0.00||0.00|ms|cave gate: shut on line hiss|open 0 ms of 10 s idle open line (want 0)
ST|dsp|check|pass|20.00||30.00|ms|cave gate: opens on speech|-30 dBFS words over the hiss: open after 20 ms, shut 0 times between words (want <= 30 ms, 0)
ST|dsp|check|pass|450.00|300.00|600.00|ms|cave gate: shuts after talk|line hiss gone 450 ms after the last word (want 300-600: 400 ms hang + fade)
ST|dsp|check|pass|20.00||30.00|ms|cave gate: opens on quiet speech|-42 dBFS words on a -60 dBFS line: open after 20 ms, shut 0 times (want <= 30 ms, 0)
ST|dsp|check|pass|-19.16||-15.00|dB|voice band filter: 100 Hz|-19.2 dB (want below -15)
ST|dsp|check|pass|-0.05|-1.00|0.50|dB|voice band filter: 1000 Hz|-0.1 dB (want -1.0 to +0.5)
ST|dsp|check|pass|-1.81|-4.00|0.50|dB|voice band filter: 3000 Hz|-1.8 dB (want -4.0 to +0.5)
ST|dsp|check|pass|-19.49||-8.00|dB|voice band filter: 6000 Hz|-19.5 dB (want below -8)
ST|dsp|check|pass|1.00|1.00|1.00|frames|modem: frame through 30 dB loss|1 frame(s) decoded, bytes match, at -54.0 dBFS
ST|dsp|check|pass|412.00||700.00|us|modem: receive time|412 us (budget 700)
ST|dsp|check|pass|96.00||250.00|us|modem: send time|96 us (budget 250)
ST|dsp|check|pass|44.00||70.00|%|audio task load: average (live)|44 % (need < 70)
ST|dsp|check|pass|49.00||85.00|%|audio task load: worst block (live)|49 % (need < 85)
ST|dsp|check|pass|48.00|47.52|48.48|kHz|audio clocks: codec bus (live)|48.00 kHz over 2 s (want 48 +-1 %)
ST|dsp|check|pass|16.00|15.84|16.16|kHz|audio clocks: speaker (live)|16.00 kHz over 2 s (want 16 +-1 %)
ST|dsp|check|pass|100.00|97.00|103.00|/s|audio clocks: loop blocks (live)|100.0 blocks a second (want 100 +-3)
ST|dsp|prof|cpu|MHz|240
ST|dsp|prof|block|peaks|38
ST|dsp|prof|block|resample in|590
ST|dsp|prof|block|modem rx|402
ST|dsp|prof|block|tones/cell in|61
ST|dsp|prof|block|squeal watch|228
ST|dsp|prof|block|beam|0
ST|dsp|prof|block|line aec (core 1)|6
ST|dsp|prof|block|headset aec|503
ST|dsp|prof|block|spk aec+wait core 0|212
ST|dsp|prof|block|mix setup|305
ST|dsp|prof|block|mix loop|1064
ST|dsp|prof|block|mix/rest|187
ST|dsp|prof|block|resample out+modem tx|649
ST|dsp|prof|mix|squeal suppressors|304
ST|dsp|prof|mix|out filters+limiters|425
ST|dsp|end|0|45
`;
