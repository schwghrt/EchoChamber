// The Echo Phone V1's self-test, on the Self-test tab. That phone has no test of its own:
// this page looks at its pins and works its chips while its normal firmware runs, over the
// UPDI adapter in K2 or over the serial header inside the case (link-v1.js).
import { CHIP, OSC_20MHZ, firmwareTag, isBlank } from "./updi.js";
import { PhoneV1, SerialLink, UpdiLink } from "./link-v1.js";
import { FILTERS, identify, named } from "./phone-v1.js";
import { decodeId, idName, sn } from "./hwid.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOOT_MS = 2000; // the phone's start, with its four notes
const ICON = { pass: "✓", fail: "✕", skip: "–" };
const stopped = () => Object.assign(new Error("stopped"), { stop: true });

let log = () => {}, run = null, answer = null;

// ---------------------------------------------------------------- the steps
// Each one adds its results with run.add(). `only` = just with that connection, `other` =
// needs a second phone on the cave line.
const STEPS = [
  { name: "Chip and firmware", go: readPhone },
  { name: "Automatic checks", go: chips },
  { name: "Lights", go: lights },
  { name: "Speaker", go: speaker },
  { name: "Ring", go: ring },
  { name: "Talk", go: talk },
  { name: "Listening", other: true, go: listen },
  { name: "Being rung", other: true, go: rung },
  { name: "Headset", only: "serial", go: headset },
];

async function readPhone(r) {
  const { link, serial } = r;
  const fuse = (await link.read(0x1282))[0] & 3;
  const id = decodeId(Array.from(await link.read(0x1300, 32)));
  r.label = id.state === "ok" ? id : null;
  // Over serial only firmware with a tag answers, and the tag is near the start.
  const flash = await link.read(0x8000, serial ? 1024 : CHIP.flash);
  if (isBlank(flash)) throw new Error("there's no firmware on this phone. Install it first, on the Update tab");
  r.fw = serial ? firmwareTag(flash) : await identify(flash, log);
  r.rev = r.label?.rev || r.fw?.rev;
  r.add("Main chip", fuse === OSC_20MHZ, fuse === OSC_20MHZ ? CHIP.name + ", answers" : "its clock is set to another speed than the firmware needs");
  await link.restart();
  await sleep(BOOT_MS);
  r.known = await r.phone.running();
  r.add("Firmware", r.known, named(r.fw) + (r.known ? ", starts and runs" : ". It doesn't run the way this test knows. Install the latest version"));
  if (!r.known) throw new Error("the rest needs firmware that runs. Install the latest version on the Update tab, then test again");
}

async function chips(r) {
  const there = await r.phone.chipsThere();
  const all = !there.codec && !there.battery && !there.volume ? "no answer, like the other two: look at their shared I2C lines and 3.3 V first" : "no answer on the I2C bus";
  r.add("Sound chip (WM8960)", there.codec, there.codec ? "answers" : all);
  r.add("Battery lights' driver (LP5024)", there.battery, there.battery ? "answers" : all);
  r.add("Volume lights' driver (LP5024)", there.volume, there.volume ? "answers" : all);
  const v = await r.phone.battery(), volts = v.toFixed(2) + " V";
  r.add("Battery voltage", v >= 3.4 && v <= 4.35, v < 2.5 ? `reads ${volts}: the measuring is broken, or there's hardly any battery` : v < 3.4 ? `${volts}, nearly empty. Charge it` : v <= 4.35 ? volts : `${volts} is more than a cell can have: look at the two resistors that measure it`);
  // For the messages on the cave line: the firmware takes the factory's figure into account.
  const c = await r.phone.clock(), off = c && c.ratio - c.factory, pct = (x) => `${(Math.round(1000 * x) / 10 || 0).toLocaleString("en", { signDisplay: "exceptZero", minimumFractionDigits: 1 })} %`;
  const good = Math.abs(off) <= 0.0075;
  if (c && c.unsure <= 0.01) r.add("Clock", good, `${pct(c.ratio)}, ${pct(off)} after the factory's correction. ${good ? "Close enough" : "Too far off"} for its messages on the cave line (0.7 %)`);
  else r.skip("Clock", "couldn't be measured: the adapter answers too slowly");
  const p = await r.phone.pins();
  const stuck = [p.ring && "Ring", p.talk && "Talk"].filter(Boolean);
  r.add("Buttons at rest", !stuck.length, stuck.length ? `${stuck.join(" and ")} read${stuck.length > 1 ? "" : "s"} as pressed with nobody pressing` : "neither is stuck");
  r.add("Ring detector at rest", !p.lineRings, p.lineRings ? "says the line is ringing. If nobody rings, it's stuck" : "quiet");
  r.add("Ring generator at rest", !p.ringOn, p.ringOn ? "is on all the time" : "off");
  // With the adapter in K2 the phone may take it for a headset, and then mutes its speaker.
  r.adapterIsHeadset = !r.serial && r.rev === "B" && p.headset;
  if (r.serial && r.rev === "B") r.add("Headset detector at rest", !p.headset, p.headset ? "says there's a headset in K2. If it's empty, the detector is stuck" : "says K2 is empty");
}

async function lights(r) {
  const colors = [["red", [128, 0, 0]], ["green", [0, 128, 0]], ["blue", [0, 0, 128]]];
  let i = 0;
  const ok = await r.phone.hold(() => r.ask("Do all the lights go red, green and blue together?", "The battery bar, the volume bar, and the lights at the headset and the speaker.", {
    every: 1200,
    tick: () => r.phone.lights(colors[i++ % 3][1]),
  }));
  r.said("Lights", ok, "all in red, green and blue", "not all of them light up in every color");
}

// The phone plays its four starting notes on the speaker and the headset at every start.
async function notes(r, title, hint) {
  const again = async () => (await r.link.restart(), await sleep(BOOT_MS));
  await again();
  return r.ask(title, hint, { extra: ["Play again", again] });
}
async function speaker(r) {
  r.said("Speaker", await notes(r, "Did you hear four rising notes from the speaker?", "The phone plays them when it starts, and it just restarted."), "plays the starting notes", "no starting notes heard");
}

async function ring(r) {
  const seen = { n: 0, on: 0, a: new Set(), b: new Set(), pair: 0 };
  const held = await r.watch("Hold the Ring button for 3 seconds, then let go", "The phone rings the cave line, and you hear it ring itself.", (p) => {
    if (p.ring && p.ringOn) {
      seen.on++;
      seen.a.add(p.ringA), seen.b.add(p.ringB);
      if (p.ringA !== p.ringB) seen.pair++;
    }
    if (p.ring) seen.n++;
    return !p.ring && seen.n >= 3 && seen.on >= 12;
  }, () => (seen.n && !seen.on ? "The button works, but the phone doesn't ring." : seen.n ? "Keep holding…" : ""));
  if (held === "skip") return r.skip("Ring button"), r.skip("Ring generator");
  r.add("Ring button", seen.n > 0, seen.n ? "works" : "the phone doesn't see it");
  if (seen.n) {
    const both = seen.a.size === 2 && seen.b.size === 2 && seen.pair >= seen.on * 0.8;
    r.add("Ring generator", seen.on > 0 && both, !seen.on ? "the phone doesn't switch its 28 V on" : both ? "28 V switched on, and both sides of the 25 Hz signal alternate at the chip" : "the 25 Hz signal at the chip's pins is wrong. Is one of them shorted?");
  }
  if (r.other && seen.on) r.said("Ringing another phone", await r.ask("Did the other phone ring?", "If you missed it, hold Ring again."), "the other phone rang", "the other phone didn't ring");
}

async function talk(r) {
  const held = await r.watch("Press the Talk button", "", (p) => p.talk);
  if (held === "skip") r.skip("Talk button");
  else r.add("Talk button", held, held ? "works" : "the phone doesn't see it");
  if (r.other) r.said("Microphone to the cave line", await r.ask("Hold Talk and speak. Do they hear you on the other phone?", "Talk into the phone itself, from where you normally would."), "heard on the other phone", "not heard on the other phone");
}

async function listen(r) {
  if (r.adapterIsHeadset) return r.skip("Cave line to the speaker", "can't be tested this way: the phone takes the adapter for a headset and mutes its speaker");
  r.said("Cave line to the speaker", await r.ask("Have someone talk on the other phone. Do you hear them here?", "From this phone's speaker. Don't press Talk here."), "heard", "the other phone wasn't heard");
}

async function rung(r) {
  const got = await r.watch("Ring this phone from the other one", "", (p) => p.lineRings);
  if (got === "skip") return r.skip("Ring detector");
  r.add("Ring detector", got, got ? "saw the ring on the line" : "didn't see a ring on the line");
  if (got) r.said("Being rung", await r.ask("Did this phone ring and flash?", "If you missed it, ring it again."), "rings and flashes", "doesn't ring or flash");
}

async function headset(r) {
  const sense = r.rev === "B";
  if (sense) {
    const inn = await r.watch("Plug a headset into K2", "", (p) => p.headset);
    if (inn === "skip") return ["Headset detector", "Headset's sound", "Headset's talk button"].forEach((n) => r.skip(n));
    r.add("Headset detector", inn, inn ? "sees it" : "doesn't see the headset");
  } else if ((await r.ask("Plug a headset into K2", "This board can't tell by itself that one is plugged in.", { yes: "It's in", no: null })) === "skip") return r.skip("Headset");
  await sleep(300);
  r.said("Headset's sound", await notes(r, "Did you hear the four notes in the headset?", "The phone just restarted. The speaker plays them too: listen in the headset."), "plays the starting notes", "no starting notes heard");
  const held = await r.watch("Press the headset's talk button", "", (p) => p.talk);
  if (held === "skip") r.skip("Headset's talk button");
  else r.add("Headset's talk button", held, held ? "works" : "the phone doesn't see it");
  if (r.other) r.said("Headset's microphone", await r.ask("Hold the headset's talk button and speak. Do they hear you on the other phone?", "Talk into the headset's microphone."), "heard on the other phone", "not heard on the other phone");
  if (sense) {
    const out = await r.watch("Unplug the headset", "", (p) => !p.headset);
    if (out !== "skip") r.add("Headset unplugged", out, out ? "seen" : "the phone still thinks it's in");
  }
}

// ---------------------------------------------------------------- running them
class Run {
  constructor(serial, other) {
    Object.assign(this, { serial, other, results: [], started: new Date(), busy: true });
    this.steps = STEPS.filter((s) => (!s.only || (s.only === "serial") === serial) && (!s.other || other));
  }
  add(name, ok, detail) {
    this.results.push({ step: this.step.name, name, result: ok ? "pass" : "fail", detail });
    draw();
  }
  skip(name, detail = "skipped") {
    this.results.push({ step: this.step.name, name, result: "skip", detail });
    draw();
  }
  said(name, ok, yes, no) {
    if (ok === "skip") this.skip(name);
    else this.add(name, ok, ok ? yes : no);
  }
  // Shows buttons and waits for one. tick runs over and over until then.
  async ask(title, hint, { yes = "Yes", no = "No", extra, every = 0, tick } = {}) {
    for (;;) {
      if (this.stop) throw stopped();
      this.card = { title, hint, buttons: [["yes", yes, "go"], ...(no ? [["no", no, "no"]] : []), ...(extra ? [["extra", extra[0]]] : []), ["skip", "Skip"]] };
      draw();
      let got;
      const pressed = new Promise((r) => (answer = r)).then((v) => (got = v));
      try {
        do {
          const t = performance.now();
          await tick?.();
          await Promise.race([pressed, ...(tick ? [sleep(Math.max(0, every - (performance.now() - t)))] : [])]);
        } while (!got);
      } finally {
        answer = null;
      }
      this.card = { title: "One moment…", spin: true };
      draw();
      if (got === "stop") throw stopped();
      if (got !== "extra") return got === "skip" ? "skip" : got === "yes";
      await extra[1]();
    }
  }
  // Looks at the phone until seen(pins) says so. true, false = it doesn't react, "skip".
  async watch(title, hint, seen, note = () => "") {
    if (this.stop) throw stopped();
    this.card = { title, hint, wait: true, buttons: [["no", "Nothing happens", "no"], ["skip", "Skip"]] };
    draw();
    let got;
    answer = (v) => (got = v);
    try {
      while (!got) {
        if (seen(await this.phone.pins())) return true;
        const n = note();
        if (n !== this.card.note) (this.card.note = n), draw();
      }
    } finally {
      answer = null;
      this.card = { title: "One moment…", spin: true };
      draw();
    }
    if (got === "stop") throw stopped();
    return got === "skip" ? "skip" : false;
  }
}

async function start(serial) {
  if (run?.busy) return;
  let port;
  try {
    port = await navigator.serial.requestPort(serial ? {} : { filters: FILTERS });
  } catch {
    return; // closed the picker
  }
  const r = (run = new Run(serial, $("vt-other").checked));
  $("vt-msg").textContent = "";
  let open = false;
  try {
    r.step = r.steps[0];
    r.card = { title: "Reading the phone…", spin: true };
    draw();
    r.link = serial ? new SerialLink(port) : new UpdiLink(port, log);
    r.phone = new PhoneV1(r.link);
    await r.link.open();
    open = true;
    for (const s of r.steps) {
      if (r.stop) throw stopped();
      r.step = s;
      r.card = { title: s.go === chips ? "Testing the chips…" : "One moment…", spin: true };
      draw();
      await s.go(r);
    }
    r.finished = true;
  } catch (e) {
    if (!e.stop) log("(Echo Phone V1 self-test: " + e.message + ")");
    r.why = e.stop ? "" : open ? problem(e.message) : serial ? noSerial(e.message) : problem(e.message);
  } finally {
    // It restarts the phone, so nothing of a test stays behind.
    if (open) await r.link.close().catch(() => {});
    Object.assign(r, { busy: false, ended: new Date(), card: null, link: null, phone: null });
    draw();
  }
}
const sentence = (s) => s[0].toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? "" : ".");
const portBusy = (m) => /open serial port|open the port|already open/i.test(m) && "The adapter's port can't be opened. Close any other program that uses it, such as the Arduino IDE.";
function problem(m) {
  return portBusy(m) || (/^(no answer|the signal|the adapter was|the phone's I2C)/.test(m)
    ? sentence(m) + " Check the cable and the battery. If the phone stays silent, take its battery out for a moment, then start again." : sentence(m));
}
const noSerial = (m) => portBusy(m) || (/^no answer/.test(m) ? "The phone doesn't answer on the serial header. It needs firmware 1.1.2-beta.1 or later, from the Update tab. If it has that, check that the adapter is a 3.3 V one, and try its RX and TX wires the other way round." : sentence(m));

// ---------------------------------------------------------------- drawing
function draw() {
  const r = run, c = r?.card;
  for (const b of document.querySelectorAll("#v1t [data-vt]")) b.disabled = !!r?.busy || !("serial" in navigator);
  $("vt-other").disabled = !!r?.busy;
  $("vt-start").hidden = !!r?.busy;
  $("vt-now").hidden = !c;
  if (c) {
    const at = r.steps.indexOf(r.step) + 1;
    $("vt-now").innerHTML = `<div class="nk">Part ${at} of ${r.steps.length}: ${esc(r.step.name)}</div><h3${c.spin ? "" : ' class="big"'}>${c.spin ? '<span class="spin" aria-hidden="true"></span>' : ""}${esc(c.title)}</h3>
      ${c.hint ? `<p class="nt">${esc(c.hint)}</p>` : ""}${c.wait ? `<p class="nt small">${esc(c.note || "It goes on by itself when the phone reacts.")}</p>` : ""}
      <div class="nb">${(c.buttons || []).map(([a, t, k]) => `<button data-va="${a}"${k ? ` class="${k}"` : ""}>${esc(t)}</button>`).join("")}<button data-va="stop" class="quiet"${r.stop ? " disabled" : ""}>Stop the test</button></div>`;
  }
  $("vt-results").hidden = !r;
  if (!r) return;
  const n = r.results.filter((x) => x.result !== "skip").length, bad = r.results.filter((x) => x.result === "fail").length, sk = r.results.length - n;
  const some = `${n} check${n === 1 ? "" : "s"}`;
  const [cls, text] = r.busy ? ["running", `Testing… ${some} so far${bad ? `, ${bad} failed` : ""}`]
    : !r.finished ? ["fail", r.results.length ? `Stopped early: ${some}, ${bad} failed` : "The test didn't start"]
    : bad ? ["fail", `${bad} of ${some} failed`] : ["pass", `All ${some} passed`];
  $("vt-verdict").className = "panel verdict " + cls;
  $("vt-verdict").innerHTML = `<span class="vi">${cls === "pass" ? "✓" : cls === "fail" ? "✕" : "…"}</span><div><b>${esc(text)}${!r.busy && sk ? `, ${sk} skipped` : ""}</b>
    ${r.why ? `<p class="why">${esc(r.why)}</p>` : ""}<small>${esc(about(r))}</small></div>`;
  let h = "", step;
  for (const x of r.results) {
    if (x.step !== step) h += `${step ? "</div>" : ""}<h4 class="parts">${esc((step = x.step))}</h4><div class="xlist">`;
    h += `<div class="xr ${x.result}"><span class="xi" aria-label="${x.result}">${ICON[x.result]}</span><div class="xn"><b>${esc(x.name)}</b><small>${esc(x.detail)}</small></div></div>`;
  }
  $("vt-list").innerHTML = h && h + "</div>" + (r.busy ? "" : `<p class="small" style="margin-top:12px">${esc(untested(r))}</p>`);
  $("vt-list").hidden = !h;
  $("vt-tools").hidden = r.busy || !r.results.length;
}
const about = (r) => `${r.label ? idName(r.label) + " " + sn(r.label.serial) : "Echo Phone V1"}${r.fw ? ", firmware " + named(r.fw) : ""} · over ${r.serial ? "the serial header" : "UPDI"} · ${(r.ended || r.started).toLocaleString()}`;
function untested(r) {
  const not = [!r.serial && "the headset, because the adapter was in its connector", !r.other && "everything that needs another phone on the cave line"].filter(Boolean);
  return not.length ? `Not tested: ${not.join(", and ")}.` : "";
}
function report() {
  const r = run;
  return [`${about(r)}`, ...r.results.map((x) => `${{ pass: "PASS", fail: "FAIL", skip: "skip" }[x.result]}  ${x.name}: ${x.detail}`), ...(r.why ? [r.why] : []), ...(r.finished ? [] : ["Stopped early."]), untested(r)].filter(Boolean).join("\n") + "\n";
}
async function copy() {
  try {
    await navigator.clipboard.writeText(report());
    $("vt-msg").textContent = "Copied.";
  } catch {
    $("vt-msg").textContent = "The browser didn't allow copying. Use Save as PDF.";
  }
}
// The browser's print dialog, with only this report on the page (index.html, print style).
function pdf() {
  const title = document.title, done = () => ((document.title = title), document.body.classList.remove("print-v1"));
  document.title = `echo-phone-v1-test-${run.label ? sn(run.label.serial) + "-" : ""}${run.started.toISOString().slice(0, 10)}`;
  document.body.classList.add("print-v1");
  window.addEventListener("afterprint", done, { once: true });
  window.print();
}

export function initTestV1(l) {
  log = l;
  $("v1t").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.vt) start(b.dataset.vt === "serial");
    else if (b.dataset.va === "stop") (run.stop = true), answer?.("stop"), draw();
    else if (b.dataset.va) answer?.(b.dataset.va);
  });
  $("vt-copy").addEventListener("click", copy);
  $("vt-pdf").addEventListener("click", pdf);
  draw();
}
