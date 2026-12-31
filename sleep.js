// Sleep tab (Sam, 2026-12-27: "yes do sleep and wake"): everything that can
// keep the Bridge awake or wake it, each lit or dark, the countdown to sleep,
// and the last sleeps with what ended each. The rules are
// src/app/power_state.h, the log is src/app/sleep_log.h. After `mon sleep on`
// the unit sends MSG_SLEEP on every change and once a second, and
// MSG_SLEEP_LOG for each sleep.
//
// The page asks for it once, when the live view starts, whichever tab is open:
// asking later could wake a Bridge that's asleep.
//
// The unit keeps its log itself, so what it did on battery shows once the
// cable is in. Connecting may restart it; the log comes back from its flash.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------------------------------------------------------------- wording
export const PSTATE = [
  ["awake", "Awake", "full speed"],
  ["quiet", "Quiet", "amps off, dim"],
  ["ready", "Getting ready", "about 2 s"],
  ["asleep", "Asleep", "blinks every 3 s"],
  ["listening", "Listening", "was that a voice?"],
];
export const POWER_WORDS = PSTATE.map((x) => x[1]);
// The firmware's short reasons, in words. Anything else is shown as it is.
const WHY = {
  poke: "a console command", PTT: "someone talking here", call: "a cell call", "audio level": "sound on the cave line or radio",
  "ring alert": "ringing", "ringing out": "ringing out", "phone plugged in": "a cell phone is plugged in", ringing: "it's ringing", talking: "someone is talking here",
  prompt: "a voice prompt", "line check": "it's checking the cave line", "sending data": "it's sending data", "radio keyed": "the radio is sending",
  "standby off": "standby is switched off", console: "typing on the console", activity: "someone using it", loopback: "a phone loopback test",
  "cave voice": "a voice on the cave line", "radio voice": "a voice on the radio", button: "a button", ring: "a ring", phone: "a cell phone plugged in", charger: "the charger",
  restart: "a restart", "USB power": "USB power", "on USB": "USB power", "power button": "the power button", stuck: "the safety net: it was stuck",
  "cave voice (VAD)": "the cave line's voice detector wouldn't go quiet", "radio voice (VAD)": "the radio's voice detector wouldn't go quiet",
  "input while arming": "a button, a ring or a phone came in between", "audio didn't stop": "the audio didn't stop",
};
// "input 14 on" = a line of the button chip (src/board/expander_pins.h).
export const INPUTS = { 1: "the headset's talk button", 2: "the headset plug", 3: "the headset supply", 9: "the radio plug", 10: "speaker volume down", 11: "speaker volume up", 12: "headset volume down", 13: "headset volume up", 14: "the Ring button", 15: "the Talk button", 16: "a spare button", 17: "a spare button" };
export function whyText(w) {
  const m = /^input (\d+)/.exec(w || "");
  if (phone && w === "audio level") return "sound on the cave line";
  return (m && INPUTS[m[1]]) || WHY[w] || w;
}
const IN_USE = ["PTT", "call", "ring alert", "ringing out", "loopback"];
export function span(ms) {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : m > 9 ? `${m} min` : m ? `${m} min ${s % 60} s` : `${s} s`;
}
// A set time: 15 s, 1.5 min, 8 h.
export const dur = (s) => (s < 60 ? `${s} s` : s < 3600 ? `${+(s / 60).toFixed(1)} min` : `${+(s / 3600).toFixed(1)} h`);
// The Monitor's Power state card and this tab say the same.
export function powerHtml(p) {
  const why = whyText(p.why), secs = p.nextS == null ? "" : p.nextS > 6500 ? "more than 1 h 45 min" : span(Math.ceil(p.nextS) * 1000); // MSG_POWER stops at 1.8 h
  let line, more = p.woke ? `Last woken by: ${whyText(p.woke)}${p.slept ? `, after ${span(p.slept)} asleep` : ""}.` : "";
  if (p.state === "awake") line = IN_USE.includes(p.why) ? `In use: ${why}.` : `Last use: ${why}. ${secs ? `Goes quiet in ${secs}.` : ""}`;
  else if (p.state === "quiet" && p.why === "on USB" && p.cable) line = "Stays up because the USB cable is in: its USB port would switch off if it slept. Unplug it to let it sleep.";
  else if (p.state === "quiet" && p.why === "on USB") line = `Stays up because it's on USB power. It only sleeps on battery.${p.dark ? " Unused for hours, so the LEDs are off." : ""}`;
  else if (p.state === "quiet") line = p.why ? `Can't sleep yet: ${why}.` : `Goes to sleep in ${secs || "a moment"}.`;
  else if (p.state === "ready") line = "Switching on the voice detectors and stopping the audio.";
  else if (p.state === "asleep") line = `Asleep for ${span(Date.now() - p.since)}. A button, a ring${phone ? " or a voice" : ", a voice or a cell phone"} wakes it.`;
  else line = "A sound woke it. If nothing more comes within 2 s, it goes back to sleep.";
  return `<ol class="pst">${PSTATE.map(([k, name, sub]) => `<li class="${k === p.state ? "on" : ""}"${k === p.state ? ' aria-current="step"' : ""}><b>${name}</b>${sub}</li>`).join("")}</ol>` +
    `<p class="pstw">${esc(line)}</p>${more ? `<p class="pstw">${esc(more)}</p>` : ""}`;
}

// ---------------------------------------------------------------- the lists
let rep = null, repAt = 0, power = null;   // last MSG_SLEEP, last MSG_POWER
const entries = new Map();                 // n -> sleep log entry
export const awakeWhy = () => (power?.state === "awake" && power.why ? whyText(power.why) : "");
const asleep = () => power?.state === "asleep";
const many = (n, one, more = one + "s") => `${n} ${n === 1 ? one : more}`;

// [name, firmware name, condition(s), note]. The conditions are the bits of
// powerstate::Cond; which list each is in follows its masks IN_USE, HOLDS and WAKES.
const USE = [
  ["Someone talks here", "talking", ["talking"]],
  ["Cell call", "call", ["call"]],
  ["A ring coming in", "ringAlert", ["ringAlert"]],
  ["Ringing out", "ringingOut", ["ringingOut"]],
  ["Phone loopback test", "loopback", ["loopback"]],
];
const HOLD = [
  ["On USB power", "onBattery", ["onUsb"], () => (power?.sleepOnUsb ? "Allowed to sleep on USB, for this test." : rep.now.onUsb ? (phone ? "Its USB port would switch off if it slept. Unplug the cable to let it sleep." : "It only sleeps on battery.") : "")],
  ["Standby switched off", "standbyOn", ["standbyOff"]],
  ["Cell phone plugged in", "phoneIn", ["phoneIn"], () => (rep.withPhone ? "Allowed to sleep with one: Settings tab." : "")],
  ["Someone talks, or a call", "talking, call", ["talking", "call"]],
  ["Ringing, in or out", "ringAlert, ringingOut, ringingIn, ringSending", ["ringAlert", "ringingOut", "ringingIn", "ringSending"]],
  ["Voice prompt", "promptWaiting, promptPlaying", ["promptWaiting", "promptPlaying"], () => (rep.now.promptWaiting && !rep.now.promptPlaying ? "Waiting for its turn." : "")],
  ["Checking the cave line", "lineCheck", ["lineCheck"]],
  ["Sending data", "sendingData", ["sendingData"]],
  ["Sending to the radio", "radioKeyed", ["radioKeyed"]],
];
// [name, firmware name, lit, reasons it's logged under, note]
const WAKE = [
  ["Voice on the cave line", "cave voice", (x) => x.pin.caveVoice, ["cave voice"], () => `The cave codec's own voice detector, threshold ${rep.vadDb} dB.`],
  ["Voice on the radio", "radio voice", (x) => x.pin.radioVoice, ["radio voice"]],
  ["A button", "button", (x) => x.pin.button, ["button"]],
  ["A ring", "ring", (x) => x.pin.ring, ["ring"]],
  ["Cell phone plugged in", "phone", (x) => x.pin.phone, ["phone"]],
  // Its pin pulses for all sorts of reasons on USB (Sam's Bridge: every second), when it isn't watched.
  ["Charger", "charger", (x) => x.pin.charger && !onCable(), ["charger"], () => (onCable() ? "Not watched on USB power." : "")],
  ["USB power", "USB power", (x) => x.onUsb, ["USB power"]],
  ["Typing on this cable", "console", (x) => x.typed, ["console"]],
  ["A prompt or other use", "prompt, activity", (x) => x.promptWaiting || x.talking || x.call || x.ringAlert || x.ringingOut || x.loopback, ["prompt", "activity", "standby off"]],
  ["Safety net", "stuck", (x) => x.stuck, ["stuck"], () => "Awake for 10 s while it should be asleep: a fault."],
];
const onCable = () => !!power && (!power.onBattery || power.cable);
const row = (key, name, fn) => `<div class="arow" id="z-${key}"><div class="an"><b>${esc(name)}</b><code>${esc(fn)}</code></div><div class="as"></div></div>`;
const panel = (id, num, name, says, rows) => `<section class="panel astep" aria-labelledby="zh-${id}"><div class="ahead"><span class="num">${num}</span><h3 id="zh-${id}">${name}</h3><p>${says}</p></div><div class="arows">${rows}</div></section>`;
let built = false;
function build() {
  if (built) return;
  built = true;
  $("z-lists").innerHTML =
    panel("use", 1, "In use", "Keeps it fully awake. Afterwards the time to sleep starts again.", USE.map((r, i) => row(`use-${i}`, r[0], r[1])).join("") + row("sound", "Last sound", "lastSoundMs") + row("note", "Last button or command", "used()")) +
    panel("hold", 2, "Holds off sleep", "It doesn't sleep while any of these is on.", HOLD.map((r, i) => row(`hold-${i}`, r[0], r[1])).join("") + row("held", "Last held up by", "held()")) +
    panel("wake", 3, "Wakes it", "What it watches while it's asleep.", WAKE.map((r, i) => row(`wake-${i}`, r[0], r[1])).join(""));
}
const shown = new Map();
function put(key, chip, look, note = "") {
  const h = (chip ? `<span class="chip ${look}">${esc(chip)}</span>` : "") + (note ? `<small>${esc(note)}</small>` : "");
  if (shown.get(key) === h) return;
  shown.set(key, h);
  $("z-" + key).children[1].innerHTML = h;
}
const ago = (ms) => (ms == null ? "None since the start" : ms + since() < 1000 ? "Now" : `${span(ms + since())} ago`);
const since = () => (rep ? Date.now() - repAt : 0);

function drawLists() {
  const flag = (keys) => (keys.some((k) => rep.now[k]) ? ["Yes", "on"] : keys.some((k) => rep.seen[k]) ? ["For a moment", "on"] : ["No", ""]);
  USE.forEach(([, , keys], i) => put(`use-${i}`, ...flag(keys)));
  HOLD.forEach(([, , keys, note], i) => put(`hold-${i}`, ...flag(keys), note?.() || ""));
  put("sound", ago(rep.soundMs), rep.soundMs != null && rep.soundMs + since() < 1000 ? "on" : "", phone ? "On the cave line or an open headset mic, loud enough to count." : "On the cave line, the radio or an open headset mic, loud enough to count.");
  put("note", ago(rep.noteMs), rep.noteMs != null && rep.noteMs + since() < 1000 ? "on" : "", rep.noteWhy ? `It was ${whyText(rep.noteWhy)}.` : "");
  const held = ["", "not quiet"].includes(rep.held) ? "" : rep.held;
  put("held", held ? whyText(held) : "Nothing", held && !asleep() ? "warn" : "");
  const all = [...entries.values()], last = all.filter((e) => e.kind === "woke").at(-1);
  WAKE.forEach(([, , lit, whys, note], i) => {
    const mine = all.filter((e) => e.kind === "woke" && whys.includes(e.why)), wrong = mine.filter((e) => e.voice === "false").length;
    const n = [note?.(), mine.length && `Woke it ${mine.length === 1 ? "once" : mine.length === 2 ? "twice" : mine.length + " times"}${wrong ? `, ${wrong === mine.length ? "" : wrong + " of them "}for nothing` : ""}${mine.includes(last) ? ". The last wake was this" : ""}.`];
    const chip = lit(rep.now) ? ["Now", "on"] : lit(rep.seen) ? ["For a moment", "on"] : asleep() ? ["Watching", ""] : ["No", ""];
    put(`wake-${i}`, ...chip, n.filter(Boolean).join(" "));
  });
}

// Unused time against the two limits, moving on between reports.
function drawBar() {
  const unused = power?.state === "awake" || power?.state === "quiet" ? rep.unusedMs + since() : power?.state === "listening" ? 0 : rep.sleepMs;
  const stay = rep.now.onUsb || rep.now.standbyOff, max = rep.sleepMs, wait = Math.max(0, rep.waitMs - since());
  $("z-bar").style.width = Math.min(100, (100 * unused) / max) + "%";
  $("z-barq").style.left = (100 * rep.quietMs) / max + "%";
  $("z-count").classList.toggle("stay", !!stay);
  $("z-q").textContent = `Quiet at ${dur(rep.quietMs / 1000)}`;
  $("z-q").style.left = `clamp(3.6em, ${(100 * rep.quietMs) / max}%, 100% - 10em)`; // inside the card, clear of the other label
  $("z-s").textContent = stay ? "No sleep now" : `Sleep at ${dur(max / 1000)}`;
  const st = power?.state;
  $("z-unused").textContent = st === "asleep" ? "Asleep." : st === "ready" ? "Unused long enough: getting ready to sleep." : st === "listening" ? "Woken by a voice: checking for 2 s." :
    `Unused for ${span(unused)}.${!stay && wait > Math.max(0, max - unused) ? ` It just tried or just woke, so the next try is in ${span(wait)}.` : ""}`;
}

// ---------------------------------------------------------------- history
// When an entry began, ms; null = before a restart, with the clock not set then.
const begun = (e) => (e.old ? (e.utc ? e.utc * 1000 : null) : repAt - (rep.nowMs - e.atMs));
const time = (d) => (d.toDateString() === new Date().toDateString() ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " ") + d.toTimeString().slice(0, 8);
const db = (v) => (v == null ? "" : `${v < 0 ? "−" : ""}${Math.abs(v)}`);
const ended = (e) => (e.kind === "asleep" ? Date.now() : begun(e) + e.ms);
function verdict(e) {
  if (e.kind === "asleep") return ["Still asleep", "on"];
  if (e.kind === "failed") return ["Didn't get to sleep", "warn"];
  if (e.why === "stuck") return ["Fault: it was stuck", "bad"];
  if (e.voice === "false") return ["False: nothing there", "warn"];
  if (e.voice === "checking") return ["Checking…", ""];
  if (e.voice === "real") return ["Real", "on"];
  return ["", ""];
}
let onlyFalse = false, drawnKey = "";
function drawHistory() {
  const all = [...entries.values()].sort((a, b) => a.n - b.n);
  const list = onlyFalse ? all.filter((e) => e.voice === "false" || e.kind === "failed" || e.why === "stuck") : all;
  const falses = all.filter((e) => e.voice === "false").length, failed = all.reduce((a, e) => a + (e.kind === "failed" ? e.times : 0), 0), stuck = all.filter((e) => e.why === "stuck").length;
  $("z-sum").innerHTML = [[all.filter((e) => e.kind !== "failed").length, "sleep", "sleeps"], [falses, "false voice wake", "false voice wakes"], [failed, "failed try", "failed tries"], [stuck, "time stuck", "times stuck"]]
    .map(([n, one, more], i) => `<span class="${i && n ? "hot" : ""}"><b>${n}</b> ${n === 1 ? one : more}</span>`).join("");
  $("z-pulse").textContent = rep.pulses ? `${many(rep.pulses, "very short signal")} woke it for an instant and didn't count.` : "";
  // The strip: asleep in colour, a mark where each sleep ended.
  const timed = all.filter((e) => begun(e) != null);
  $("z-stripbox").hidden = !timed.length;
  if (timed.length) {
    const from = begun(timed[0]), now = Date.now(), len = Math.max(1000, now - from), x = (t) => (100 * (t - from)) / len;
    $("z-strip").innerHTML = timed.map((e) => {
      if (e.kind === "failed") return `<b class="no" style="left:${x(ended(e))}%"></b>`;
      return `<i style="left:${x(begun(e))}%;width:${Math.max(0.15, x(ended(e)) - x(begun(e)))}%"></i>` + (e.kind === "woke" ? `<b class="${e.voice === "false" || e.why === "stuck" ? "no" : ""}" style="left:${x(ended(e))}%"></b>` : "");
    }).join("");
    $("z-from").textContent = time(new Date(from));
    $("z-to").textContent = `Now, ${span(len)} later`;
  }
  // The list, only when it changed: it may be scrolled or read.
  const key = JSON.stringify([onlyFalse, list, Math.round((repAt - rep.nowMs) / 2000)]);
  if (key === drawnKey) return;
  drawnKey = key;
  $("z-rows").innerHTML = list.slice().reverse().map((e, i, rows) => {
    const [v, look] = verdict(e), at = begun(e), t = at == null ? null : new Date(at);
    const restart = e.old && i && !rows[i - 1].old ? `<li class="cut">The unit restarted</li>` : "";
    const what = e.kind === "asleep" ? "Fell asleep" : e.kind === "failed" ? (e.times > 1 ? `Tried ${e.times} times in ${span(e.ms)}` : "Tried to sleep") : `Slept ${span(e.ms)}`;
    const why = e.kind === "asleep" ? "" : e.kind === "failed" ? `Stopped by: ${whyText(e.why)}` : `Woken by ${whyText(e.why)}`;
    const then = e.voice === "real" ? `Then: ${whyText(e.then)}.` : e.voice === "cut" ? `Couldn't tell: ${whyText(e.then)} came in between.` : "";
    const det = [e.starts > 1 && `The voice detectors needed ${e.starts} starts.`, (e.starts > 1 || e.kind === "failed") && e.after != null && `Loudest input ${db(e.before)} dBFS before, ${db(e.after)} after.`, e.kind === "woke" && e.ms > 10000 && e.pct < 90 && `Really asleep only ${e.pct} % of it.`].filter(Boolean).join(" ");
    return `${restart}<li><time${t ? ` datetime="${t.toISOString()}"` : ""}>${t ? time(t) : "Clock not set"}</time><div><b>${esc(what)}</b>${why ? ` <span>${esc(why)}.</span>` : ""}${then || det ? `<small>${esc([then, det].filter(Boolean).join(" "))}</small>` : ""}</div>${v ? `<span class="chip ${look}">${esc(v)}</span>` : "<span></span>"}</li>`;
  }).join("") || `<li class="empty">${onlyFalse && all.length ? "No false wakes or failed tries." : "No sleep yet."}</li>`;
}
function save() {
  if (!rep) return;
  const iso = (ms) => (ms == null ? "" : new Date(ms).toISOString());
  const cols = ["n", "from", "to", "kind", "why", "voice", "then", "tries", "asleep_pct", "detector_starts", "input_before_dbfs", "input_after_dbfs"];
  const rows = [...entries.values()].sort((a, b) => a.n - b.n).map((e) => [e.n, iso(begun(e)), e.kind === "asleep" || begun(e) == null ? "" : iso(ended(e)), e.kind, e.why, e.voice, e.then, e.kind === "failed" ? e.times : "", e.kind === "woke" ? e.pct : "", e.starts, e.before ?? "", e.after ?? ""]);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([[cols, ...rows].map((r) => r.map((c) => (/[",]/.test(c) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\n") + "\n"], { type: "text/csv" }));
  a.download = `echo-sleep-${sample ? "sample-" : ""}${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------------------------------------------------------------- in and out
let sample = false, api = null;
// The three tick boxes are on this tab and on the Power tab (Sam, 2026-12-30 and 31).
// Both sets show what the unit reports, whichever one was clicked.
const usbBoxes = () => [$("z-usb"), $("w-sleepusb")], fastBoxes = () => [$("z-fast"), $("w-fast")], batBoxes = () => [$("z-onbat"), $("w-onbat")];
let batWant = null; // what was clicked, until the unit reports it
function drawTicks() {
  // On battery without a cable there's nothing to choose.
  for (const b of batBoxes()) (b.checked = batWant ?? !!power?.cable), (b.disabled = batWant != null), (b.closest("label").hidden = !power || (power.onBattery && !power.cable));
  for (const b of usbBoxes()) (b.checked = !!power?.sleepOnUsb), (b.closest("label").hidden = !power || phone || (power.onBattery && !power.sleepOnUsb));
  for (const b of fastBoxes()) (b.checked = !!rep?.fast), (b.closest("label").hidden = rep?.fast == null);
}
function draw() {
  if (!rep || $("p-sleep").hidden) return;
  build();
  $("z-body").hidden = false;
  if (power) $("z-state").innerHTML = powerHtml(power);
  drawBar();
  drawLists();
  drawHistory();
}
// What an Echo Phone doesn't have. It never sleeps with the cable in: its console is the
// ESP32's own USB, which stops then.
let phone = false;
function fitDevice(dev) {
  build();
  phone = dev === "EchoPhoneV2";
  for (const b of batBoxes()) {
    const small = b.closest("label").querySelector("small"), to = phone ? "goes quiet but doesn't sleep, and" : "goes quiet and sleeps, and";
    small.textContent = small.textContent.replace(/goes quiet .*?, and/, to);
  }
  for (const [key, list] of [["use", USE], ["hold", HOLD], ["wake", WAKE]])
    list.forEach(([name], i) => ($(`z-${key}-${i}`).style.display = phone && /radio|cell (phone|call)/i.test(name) ? "none" : ""));
}
export function takeSleep(r, dev) {
  fitDevice(dev);
  // Restarted: it sends its log again, as far as it had saved it.
  if (rep && r.nowMs < rep.nowMs) entries.clear();
  rep = r;
  repAt = Date.now();
  drawTicks();
  draw();
}
export function takeSleepLog(e) {
  entries.set(e.n, e);
  // The unit keeps 60; the page keeps what it has seen, up to a long night's worth.
  if (entries.size > 1000) entries.delete(Math.min(...entries.keys()));
}
export function takeSleepPower(p) {
  power = p;
  if (batWant === !!p.cable) batWant = null;
  drawTicks();
  draw();
}
export function clearSleep(isSample = false) {
  sample = isSample;
  rep = power = batWant = null;
  sayBat("");
  entries.clear();
  drawnKey = "";
  drawTicks();
  $("z-body").hidden = true;
  $("z-msg").textContent = "";
}
export const drawSleep = draw;

// Right after `mon on` was answered, so the unit is awake.
export async function sleepLive(link) {
  try {
    await link.send("mon sleep on\r");
    const m = await link.waitFor(/MONITOR sleep.*|usage: mon.*/, 2500);
    if (/sleep on/.test(m[0])) return;
    $("z-msg").className = "msg note";
    $("z-msg").textContent = "This unit's firmware doesn't report this yet. It needs a newer one. The sample data shows what it looks like.";
  } catch {
    $("z-msg").className = "msg bad";
    $("z-msg").textContent = "The unit didn't answer. Disconnect and connect to try again.";
  }
}
// Asleep, the first characters only wake it.
async function wake(link) {
  if (power?.state !== "asleep" && power?.state !== "ready") return;
  await link.send("\r\r\r\r");
  await new Promise((ok) => setTimeout(ok, power?.state === "ready" ? 5000 : 1000));
  await link.send("\r");
}
function sayBat(text, look = "note") {
  for (const id of ["z-batmsg", "w-batmsg"]) ($(id).className = `msg ${look}`), ($(id).textContent = text);
}
async function runOnBattery(on) {
  const link = api?.current()?.link;
  if (sample || !link || batWant != null) return drawTicks();
  batWant = on;
  sayBat("");
  drawTicks();
  let ok = false;
  try {
    await wake(link);
    await link.send(`onbattery ${on ? "on" : "off"}\r`);
    const r = await link.waitFor(/ONBATTERY (can't: .*|on\b.*|off\b.*)|unknown command/, 4000);
    ok = /^o/.test(r[1] || "");
    if (!r[1]) sayBat("This unit's firmware can't do this yet. Update it first.");
    else if (!ok) sayBat(`Can't run from the battery: ${r[1].slice(7).trim()}.`);
  } catch {
    sayBat("The unit didn't answer. Try again.", "bad");
  }
  if (ok) await new Promise((done) => setTimeout(done, 3000)); // its report comes meanwhile
  batWant = null;
  drawTicks();
}
async function standby(what) {
  if (sample) return;
  const link = api?.current()?.link;
  if (!link) return;
  try {
    await wake(link);
    await link.send(`standby ${what}\r`);
  } catch {}
}
export function initSleep(hooks) {
  api = hooks;
  $("z-save").addEventListener("click", save);
  $("z-false").addEventListener("change", (e) => ((onlyFalse = e.target.checked), draw()));
  for (const b of batBoxes()) b.addEventListener("change", () => runOnBattery(b.checked));
  for (const b of usbBoxes()) b.addEventListener("change", () => standby(b.checked ? "usb" : "usb off"));
  for (const b of fastBoxes()) b.addEventListener("change", () => standby(b.checked ? "fast" : "fast off"));
  setInterval(() => {
    if (!rep || $("p-sleep").hidden) return;
    drawBar();
    drawHistory();
  }, 500);
}
