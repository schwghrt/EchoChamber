// Audio paths tab (Sam, 2026-12-28: "some way to visualize the audio paths and
// when they're open and what everything is doing in the path"): a live drawing
// of the unit. Every input is a row on the left, every output a row on the
// right, with the boxes its sound goes through in the order the firmware runs
// them (mixSamples() and around it, src/audio/audio.cpp). The wires between show
// who hears whom.
//
// It draws the same reports as the Audio tab (MSG_LOOP, 10 a second, see
// audio-loop.js); that tab has every number, this one the picture.
//
// An Echo Phone's drawing has no radio and cell phone rows (Sam, 2026-12-31). See setDevice().
//
// A wire is shut (thin, gray), open but quiet (thin, in its voice's color) or
// carrying sound (thick and moving; thicker is louder).
//
// A double-click on a box switches that step off or on in the unit (Sam,
// 2026-12-28), with the console command it already has. See SWITCHES. A click
// shows sliders for its settings. See TUNES.

import { dataNow } from "./cave.js";
import { span } from "./sleep.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const QUIET = -Infinity;
const CARRIES = -50; // dBFS: louder than this counts as sound, below is hiss
const db = (v) => `${v >= 0.05 ? "+" : v <= -0.05 ? "−" : ""}${Math.abs(v).toFixed(Math.abs(v) < 9.95 ? 1 : 0)} dB`;
const size = (v) => `${Math.abs(v).toFixed(0)} dB`;
const lvl = (v) => (v == null || v <= -90 ? "silent" : `${v < -0.5 ? "−" : ""}${Math.abs(v).toFixed(0)} dBFS`);

// ---------------------------------------------------------------- the boxes
// f(r, level in, talk: some sound came in during the last second) -> { s: state (about 13 letters fit), look, gain: dB for the bar,
// door / band / beam: what is drawn instead of it, shut: nothing gets past,
// out: level behind it (as it came in if left out), n: the words under the drawing }
// rests: always in the path, so it lights up only while sound goes through it
// (Sam, 2026-12-28: "why are these active?").
// Looks as on the Audio tab: on = doing its job, warn = held back or turned
// down, bad = a fault, off = switched off, "" = ready but idle.

// The mics' levellers are lit as long as their mic is open (Sam, 2026-12-29: "Just have
// it turn on when ptt is pressed").
const MIC_SHUT = "The mic is closed, so it holds this setting.";
function leveller(on, gain, sounds, why, idle = "Nobody is talking, so it holds this setting.") {
  if (!on || gain == null) return { s: "Off", look: "off", n: "Switched off: the sound goes on as it is." };
  const s = gain > 0.5 ? `Boost ${db(gain)}` : gain < -0.5 ? `Down ${size(gain)}` : "As it is";
  return { s, look: why ? "warn" : sounds ? "on" : "", gain, n: why || (sounds ? (gain > 0.5 ? "Making it louder." : gain < -0.5 ? "Making it quieter." : "Already the right level.") : idle) };
}
const levelled = (o, level) => ({ ...o, out: level + (o.gain ?? 0) });
function limiter(hit, gain, ceiling) {
  return hit && gain < -0.05 ? { s: `Down ${size(Math.min(gain, -1))}`, look: "warn", gain, n: `The peaks are over ${ceiling}, so it takes ${db(-gain).slice(1)} off.` } : { s: "Not needed", look: "", gain: 0, n: `Steps in when a peak goes over ${ceiling}.` };
}
function canceller(r, k, open, whose) {
  const f = (x) => r.seen[k + x], c = r[k];
  if (!r.now[k + "On"]) return { s: "Off", look: "off", n: "Switched off." };
  if (f("Probing")) return { s: "Measuring", look: "on", n: "Playing a short test sound to measure how late the echo comes back." };
  if (!open) return { s: "Waiting", look: "", n: "Its mic is closed." };
  if (!f("Echo")) return { s: "No echo", look: "", n: `Nothing to take out: we aren't playing anything on ${whose}.` };
  const removed = c.removed > 0.5 ? c.removed : 0;
  return {
    s: removed ? `Echo −${size(removed)}` : "Working", look: "on", gain: -removed,
    n: `Taking our own sound from ${whose} back out${removed ? `: ${size(removed)} quieter in the last second` : ""}. ${f("Talker") ? "Someone is talking, so it has stopped learning for now." : f("Learning") ? "Learning as it goes." : ""}`,
  };
}
const squeal = (r, notch, hz) => (!r.now.howlOn ? { s: "Off", look: "off", n: "Switched off." } : notch ? { s: `Cut ${hz} Hz`, look: "warn", n: `Cutting a squeal at ${hz} Hz.` } : { s: "No squeal", look: "", n: "Listening for a squeal." });
// As last told by the unit (TUNES); before that, the normal one.
const cutoff = (name, normal) => tuned?.[name]?.now ?? normal;
const bassCut = (id, on, n = "Switched off, as normal.") => ({ rests: true, s: on ? "On" : "Off", look: on ? "on" : "off", band: [on, false], n: on ? `Taking out everything below ${cutoff(`${id}.from`, 300)} Hz.` : n });
const voiceBand = (id) => (r) => ({ rests: true, s: r.now.voiceBand ? `${cutoff(`${id}.from`, 300)}–${cutoff(`${id}.to`, 3400)} Hz` : "Off", look: r.now.voiceBand ? "on" : "off", band: [r.now.voiceBand, r.now.voiceBand], n: r.now.voiceBand ? "Lets only the voice band through." : "Switched off." });
// Quiet mode (Sam, 2026-12-29): the unit only listens and keeps the last quarter
// second. Once awake it plays the input that woke it from there, and catches up in
// the first pause (src/audio/quiet_buffer.h).
const BUFFER_MS = 250;
const RESTS = "Quiet mode: the unit only listens, so this step rests until something wakes it.";
const bufferBox = (id) => (r) => {
  const b = r.buffer;
  if (!b) return { s: "Not in it yet", look: "off", n: "This unit's firmware has no buffer yet." };
  if (id === "radio" && !r.now.radioIn) return { s: "Not needed", look: "", fill: 0, shut: true, n: "No radio is plugged in, so there's nothing to keep." };
  const fill = b.ms / BUFFER_MS;
  if (r.now.quietListen) return { s: "Buffering", look: "on", fill, shut: true, n: `Quiet mode: keeping the last ${b.ms} ms, so the first word isn't lost when the unit wakes.` };
  if (b.late === id) return { s: `${b.ms} ms late`, look: "warn", fill, n: "Awake: playing what it kept, from before the sound began. It catches up in the next pause." };
  return { s: "Live", look: "", fill: 0, n: "Empty: the sound goes straight through. It fills when the unit goes quiet." };
};
const BUFFER = (col, id) => [col, "Buffer", "In quiet mode this keeps the last quarter second, so nothing is lost when a sound wakes the unit.", bufferBox(id)];
// The radio's own short buffer, always running while awake (RadioEarly in
// src/audio/radio_gate.h). The unit's setting, so the bar is its share of the longest.
const EARLY_MAX = 200;
const gateBuffer = (r) => {
  const ms = r.radioEarly;
  if (ms == null) return { s: "Not in it yet", look: "off", n: "This unit's firmware has no gate buffer yet." };
  if (!ms) return { s: "Off", look: "off", n: "Set to 0, so the gate can cut the start of the first word." };
  // Lit with the radio's port, and on until the gate shuts (Sam, 2026-12-30).
  const lit = shown.get("p-in-radio") > CARRIES || r.seen.radioReceiving || r.seen.radioTones;
  return { s: `${ms} ms late`, look: lit ? "on" : "", fill: ms / EARLY_MAX, n: `Always holding the last ${ms} ms. The gate listens ahead of it, so it's open before the word gets there.` };
};
// The fixed gains (Sam, 2026-12-30: "add the fixed gains to the audio paths"). after: what
// is loud behind it; the mics' levels are measured behind their gain already.
const fixedGain = (k, n, after = (l) => l) => (r, l) => {
  const g = r.fixed?.[k];
  if (g == null) return { s: "Fixed", look: "", n: "This unit's firmware doesn't say how much yet. Update it on the Update tab." };
  return { rests: true, s: db(g), look: "on", gain: g, out: after(l, g, r), n };
};
const speakerLive = (r) => !r.now.speakerMuted && r.gain.speaker > -63;
// Turns only the sidetone down, 6 dB for each squeal (sidetoneGuard() in src/main.cpp).
let squeals = null, squealUntil = 0;
const squealWatch = (r) => {
  const n = r.count.sidetoneSqueals, cut = r.sidetoneCut;
  if (squeals != null && n > squeals) squealUntil = Date.now() + 3000;
  squeals = n;
  const total = `${n || "No"} squeal${n === 1 ? "" : "s"} since the unit started.`;
  if (cut === Infinity) return { s: "Sidetone off", look: "bad", n: `It kept squealing, so your own voice is off in the earpiece until the headset is plugged in again. ${total}` };
  if (Date.now() < squealUntil) return { s: "Squeal!", look: "warn", gain: cut ? -cut : null, n: `It just found a squeal and turned your own voice down 6 dB in the earpiece. ${total}` };
  if (cut) return { s: `Down ${cut} dB`, look: "warn", gain: -cut, n: `Your own voice stays ${cut} dB down in the earpiece until the headset is plugged in again. ${total}` };
  if (r.seen.squealWatch) return { s: "Watching", look: "on", n: `Listening to the headset mic for a squeal. ${total}` };
  return { s: "Waiting", look: "", n: `Your own voice isn't in the earpiece now, so there's nothing to squeal. ${total}` };
};
const talkDoor = (r, open, other) => ({
  s: open ? (r.seen.ptt ? "PTT pressed" : "Hands-free") : "Shut", look: open ? "on" : "", door: open, shut: !open,
  n: open ? (r.seen.ptt ? "PTT is pressed, so this mic is open." : "Open for the cell call without pressing PTT.") : other ? other : "Press PTT to open it.",
});

// ---------------------------------------------------------------- on and off
// What a double-click sends. on(r): what the unit says it is now (null: this
// report can't tell). normal: how it starts after a restart. tune: its name among
// the unit's settings, for the ones it can save (Sam, 2026-12-28). also: the other boxes that go with it, one command for all.
// itself: the unit also switches it off on its own when it measures no echo.
const SWITCHES = {
  aec: { off: "aec off", back: "aec on", on: (r) => r.now.lineOn, itself: true },
  haec: { off: "haec off", back: "haec on", on: (r) => r.now.headsetOn, itself: true },
  saec: { off: "saec off", back: "saec on", on: (r) => r.now.speakerOn },
  alc: { off: "alc off", back: "alc on", on: (r) => r.now.levellersOn, also: "all the levellers on the left: cave line, headset mic, built-in mics and radio", phoneAlso: "all the levellers on the left: cave line, headset mic and built-in mics" },
  cavegate: { off: "cavegate off", back: "cavegate on", on: (r) => r.now.caveGateOn },
  howl: { off: "howl off", back: "howl on", on: (r) => r.now.howlOn, also: "every squeal cut: cave line, headset mic and built-in mics" },
  beam: { off: "beam off", back: "beam on", on: (r) => (r.seen.builtInOpen ? r.seen.beamOn : null) },
  radiohp: { tune: "radiobass.on", off: "radio hp off", back: "radio hp on", on: (r) => r.now.radioBassCut, normal: false },
  cavetx: { off: "cavetx off", back: "cavetx on", on: (r) => r.now.caveSendLevel },
  radiotx: { off: "radio level off", back: "radio level on", on: (r) => r.now.radioSendLevel },
  band: { tune: "band.on", off: "band off", back: "band on", on: (r) => r.now.voiceBand, also: "the voice filters to both the cave line and the radio", phoneAlso: "" },
  hshp: { tune: "hsbass.on", off: "hshp off", back: () => `hshp ${cutoff("hsbass.from", 300)}`, on: (r) => r.now.headsetBassCut, normal: false },
  spkhp: { tune: "spkbass.on", off: "spkhp off", back: () => `spkhp ${cutoff("spkbass.from", 300)}`, on: (r) => r.now.speakerBassCut, normal: false },
  // Back to the level on the Settings tab, not one of our own.
  sidetone: { off: "sidetone off", on: (r) => (r.now.headsetIn && r.seen.headsetMicOpen ? r.seen.sidetone : null), back: async (link) => {
    await link.send("user\r");
    return `sidetone ${(await link.waitFor(/USER .*sidetonedb=(-?[\d.]+)/, 3000))[1]}`;
  } },
};
const known = new Map(); // switch -> on or off, as last reported or sent
let before = {};
// During a ring or a test the steps don't run, and their flags are all 0. Twice in a
// row counts, for the report in which one of those begins or ends.
function learnSwitches(r) {
  const runs = r.level.caveClean != null && !r.seen.ringIn && !r.seen.ringOut && !r.now.selfTest && !r.now.loopback && Date.now() > settling;
  const is = {};
  if (runs) for (const [id, sw] of Object.entries(SWITCHES)) {
    is[id] = sw.on(r);
    if (is[id] != null && is[id] === before[id]) known.set(id, is[id]);
  }
  before = is;
}
// The unit's default if it says so (TUNES), else the firmware's.
const saved = (id) => tuned?.[SWITCHES[id].tune];
const normally = (id) => (saved(id) ? saved(id).normal > 0.5 : SWITCHES[id].normal ?? true);
const isOn = (id) => known.get(id) ?? normally(id);
const switched = new Set(); // by us, on this page
const isChanged = (id) => isOn(id) !== normally(id) && (!SWITCHES[id].itself || switched.has(id));
const drawn = (id) => [...boxes.values()].some((b) => b.stage[4] === id); // the Phone has no radio boxes
const changed = () => Object.keys(SWITCHES).filter((id) => drawn(id) && isChanged(id));

// ---------------------------------------------------------------- the rows
// The built-in mics are always there, headset or not, and light up with any sound; the
// PTT box is what stops it (Sam, 2026-12-29).
// Stages: [column 0..5, name, what it's for, f, its switch if it has one]. A voice keeps its color all
// the way. echo: which output comes back into this input.
const ALL_INPUTS = [
  { id: "cave", name: "Cave line", who: "The cave line", there: () => true, level: (r) => r.level.caveIn, state: (r) => (r.seen.ringIn ? "Ringing in" : r.seen.lineCheck ? "Line check" : r.now.noPhones ? "No phones on it" : ""), stages: [
    [0, "Echo cancel", "What we send down the wire comes back up it. This takes our own sound out again.", (r) => ({ ...canceller(r, "line", true, "the cave line") }), "aec"],
    [1, "Mute", "Keeps noises that aren't speech off every output: our own line check, and noises another unit warned us about.", (r) => ({ s: r.seen.caveMuted ? "Muted" : "Not needed", look: r.seen.caveMuted ? "warn" : "", door: !r.seen.caveMuted, shut: r.now.caveMuted, out: r.level.caveClean ?? QUIET, n: r.seen.caveMuted ? "Muted until the noise is over." : "The sound goes straight through." })],
    BUFFER(2, "cave"),
    [3, "Leveller", "Brings every caller to the same loudness, however long the wire.", (r, l) => levelled(leveller(r.now.levellersOn, r.gain.caveLevel, r.seen.caveGateOpen, r.now.caveHold ? "Held still after a ring." : r.seen.echoDecides ? "What comes in is mostly our own echo, so it doesn't turn that up." : ""), l), "alc"],
    [4, "Gate", "Keeps the hiss of the idle line out. It opens for a voice.", (r) => {
      const out = r.level.caveMix ?? QUIET;
      if (!r.now.caveGateOn) return { s: "Always open", look: "off", door: true, out, n: "The gate is switched off, so everything gets through." };
      if (r.seen.caveGateOpen) return { s: "Open", look: "on", door: true, out, n: "There's a voice on the line." };
      if (r.seen.echoDecides) return { s: "Our echo", look: "warn", gain: r.gain.caveGate, out, n: `It's our own echo, so it's turned down by ${size(r.gain.caveGate ?? 0)}.` };
      return { s: "Shut", look: "", door: false, shut: true, out: QUIET, n: `Opens above ${lvl(r.level.gateThreshold)}. The line is at ${lvl(r.level.caveClean)}.` };
    }, "cavegate"],
    [5, "Squeal cut", "Finds a squeal (a single steady tone) and cuts it out.", (r) => squeal(r, r.now.caveNotch, r.notchHz.cave), "howl"],
  ] },
  { id: "headset", name: "Headset mic", who: "You (headset mic)", there: (r) => r.now.headsetIn, level: (r) => r.level.headsetRaw, state: () => "", stages: [
    [0, "Mic gain", "A fixed gain inside the codec chip. The sidetone gets it too.", fixedGain("headsetMic", "Added before anything else, so the level on the left already has it.")],
    [1, "PTT", "The mic only goes on while you press PTT, or in a hands-free cell call.", (r) => talkDoor(r, r.seen.headsetMicOpen)],
    [2, "Echo cancel", "The mic hears the earpiece. This takes that out again.", (r) => ({ ...canceller(r, "headset", r.seen.headsetMicOpen, "the earpiece"), out: r.level.headsetClean ?? QUIET }), "haec"],
    [3, "Leveller", "Brings your voice to the right loudness.", (r, l) => levelled(leveller(r.now.levellersOn, r.gain.headsetMicLevel, r.seen.headsetMicOpen, "", MIC_SHUT), l), "alc"],
    [4, "Squeal cut", "Finds a squeal (a single steady tone) and cuts it out.", (r) => ({ ...squeal(r, r.now.headsetIn && r.now.micNotch, r.notchHz.mic), out: r.now.headsetIn ? r.level.micMix : QUIET }), "howl"],
  ] },
  { id: "mics", name: "Built-in mics", who: "You (built-in mics)", there: () => true, level: (r) => Math.max(r.level.micA ?? QUIET, r.level.micB ?? QUIET), state: () => "", pair: [
    // Two mics (Sam, 2026-12-28): each has its own port and wire up to where the beam adds them.
    { id: "a", name: "Mic A", level: (r) => r.level.micA, used: () => true },
    { id: "b", name: "Mic B", level: (r) => r.level.micB, used: (r) => r.seen.beamOn },
  ], stages: [
    [0, "Mic gain", "A fixed gain inside the codec chip, the same for both mics.", fixedGain("builtInMics", "Added before anything else, so the levels on the left already have it.")],
    [1, "PTT", "The mics only go on while you press PTT, or in a hands-free cell call.", (r) => talkDoor(r, r.seen.builtInOpen, r.now.headsetIn && "A headset is plugged in, so its mic is used.")],
    [2, "Mic beam", "Joins mic A and mic B into one, so that they listen in one direction, to you.", (r, l) => {
      const a = r.beam.angle;
      if (!r.seen.builtInOpen) return { s: "Waiting", look: "", n: "The mics are closed." };
      if (!r.seen.beamOn) return { s: "Off", look: "off", n: "Switched off: only mic A is used." };
      return { s: a ? `${Math.abs(a)}° ${a > 0 ? "left" : "right"}` : "Ahead", look: "on", beam: a, out: r.level.beam ?? l, n: `${r.seen.beamSteering ? "Following the talker" : "Fixed"}, pointing ${a ? `${Math.abs(a)}° to the ${a > 0 ? "left, toward mic B" : "right, toward mic A"}` : "straight ahead"}.` };
    }, "beam"],
    [3, "Echo cancel", "The mics hear the speaker. This takes that out again.", (r) => ({ ...canceller(r, "speaker", r.seen.builtInOpen, "the speaker"), out: r.level.builtInClean ?? QUIET }), "saec"],
    [4, "Leveller", "Brings your voice to the right loudness.", (r, l) => levelled(leveller(r.now.levellersOn, r.gain.builtInLevel, r.seen.builtInOpen, "", MIC_SHUT), l), "alc"],
    [5, "Squeal cut", "Finds a squeal (a single steady tone) and cuts it out.", (r) => ({ ...squeal(r, !r.now.headsetIn && r.now.micNotch, r.notchHz.mic), out: r.now.headsetIn ? QUIET : r.level.micMix }), "howl"],
  ] },
  { id: "radio", name: "Radio", who: "The radio", there: (r) => r.now.radioIn, level: (r) => r.level.radioRaw, state: (r) => (r.seen.radioKeyed ? "Keyed" : ""), stages: [
    [0, "Bass cut", "Takes hum out of the radio's sound.", (r) => ({ ...bassCut("radiobass", r.now.radioBassCut), out: r.level.radioCut ?? QUIET }), "radiohp"],
    BUFFER(1, "radio"),
    [2, "Gate buffer", "Holds the radio's sound back a little, so the gate has opened before the first syllable gets to it. Not the quiet mode buffer: this one always runs while the unit is awake.", gateBuffer],
    [3, "Gate", "Keeps the radio's hiss out. It opens when someone talks on the radio.", (r) => {
      if (r.seen.radioReceiving) return { s: "Open", look: "on", door: true, n: "Someone is talking on the radio." };
      if (r.seen.radioTones) return { s: "Tones only", look: "warn", door: true, n: "We're sending on the radio. What it says meanwhile goes to the speaker and headset only." };
      return { s: "Shut", look: "", door: false, shut: true, out: QUIET, n: r.seen.radioKeyed ? "We're sending on the radio, so it can't receive." : `Opens above ${lvl(r.level.radioThreshold)}. The radio is at ${lvl(r.level.radioCut)}.` };
    }],
    [4, "Leveller", "Brings every radio to the same loudness.", (r, l) => {
      const o = leveller(r.now.levellersOn, r.seen.radioTones && !r.seen.radioReceiving ? r.gain.keyedLevel : r.gain.radioLevel, r.seen.radioReceiving || r.seen.radioTones);
      return { ...o, out: l <= -90 ? QUIET : r.level.radioMix ?? QUIET };
    }, "alc"],
  ] },
  { id: "phone", name: "Cell phone", who: "The cell phone", there: (r) => r.now.call, away: "No call", level: (r) => r.level.phoneIn, state: () => "In a call", stages: [
    [0, "Call", "The phone only joins in during a call.", (r) => ({ s: r.now.call ? "In a call" : "Shut", look: r.now.call ? "on" : "", door: r.now.call, shut: !r.now.call, n: r.now.call ? "The phone is in the mix." : "No call." })],
    [1, "Cave gain", "A fixed gain on the way to the cave line only. The headset, speaker and radio get the phone as it comes in.", fixedGain("phoneToCave", "Only the cave line hears the difference.")],
  ] },
  { id: "own", name: "Bridge's voice", who: "The Bridge", phoneName: "Phone's voice", phoneWho: "The Phone", inside: true, there: () => true, level: (r) => (r.seen.ringIn || r.seen.ringOut ? Math.max(r.level.speakerOut ?? QUIET, r.level.headsetOut ?? QUIET) : r.seen.prompt ? r.level.promptMix : QUIET), state: (r) => (r.seen.ringIn || r.seen.ringOut ? "Ring sound" : r.seen.prompt ? "Speaking" : r.seen.testTone ? "Test tone or warning" : "Nothing to say"), stages: [] },
];
const ALL_OUTPUTS = [
  { id: "cave", name: "Cave line", to: "cave line", there: () => true, level: (r) => r.level.caveOut, state: (r) => (r.seen.ringOut ? "Ringing out" : r.seen.dataOut ? "Sending data" : ""), stages: [
    [2, "Leveller", "Brings what we send to the loudness the line needs.", (r, l, talk) => levelled(leveller(r.now.caveSendLevel, r.gain.caveSendLevel, talk), l), "cavetx"],
    [3, "Voice filter", "Keeps only the part of the sound a phone line carries.", voiceBand("caveband"), "band"],
    [4, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => ({ ...limiter(r.seen.limitCave, r.gain.limitCave, "the limit"), out: r.level.caveOut ?? QUIET })],
  ] },
  { id: "headset", name: "Headset", to: "headset", there: (r) => r.now.headsetIn, level: (r) => r.level.headsetOut, state: () => "", stages: [
    [1, "Volume", "The headset volume from the buttons.", (r, l) => ({ rests: true, s: r.gain.headset == null ? "Waiting" : db(r.gain.headset), look: r.gain.headset == null ? "" : "on", gain: r.gain.headset, out: l + (r.gain.headset ?? 0), shut: r.gain.headset != null && r.gain.headset <= -60, n: "Set with the volume buttons." })],
    [2, "Bass cut", "Takes out the bass, for tests.", (r) => bassCut("hsbass", r.now.headsetBassCut), "hshp"],
    [3, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => limiter(r.seen.limitHeadset, r.gain.limitHeadset, "the limit")],
    [4, "Squeal watch", "Your own voice in the earpiece can squeal when the headset mic hears it. This listens for that and turns only your own voice down, 6 dB each time.", squealWatch],
    [5, "Sidetone", "Adds your own voice to the earpiece, so you hear yourself talk.", (r) => ({ s: r.seen.sidetone ? `You ${db(r.gain.sidetone ?? 0)}` : "Waiting", look: r.seen.sidetone ? "on" : "", gain: r.seen.sidetone ? r.gain.sidetone : null, out: r.level.headsetOut ?? QUIET, n: r.seen.sidetone ? "Your own voice is in the earpiece." : "Comes on while the headset mic is open." }), "sidetone"],
  ] },
  { id: "speaker", name: "Speaker", to: "speaker", there: () => true, level: (r) => r.level.speakerOut, state: () => "", stages: [
    [1, "Prompt gain", "A fixed gain for the voice prompts on the speaker, in place of the boost. They play at half volume or more.", (r, l) => ({ ...fixedGain("prompts", r.seen.prompt ? "A prompt is playing with it." : "No prompt is playing.")(r, l), rests: false, ...(r.fixed && !r.seen.prompt && { look: "" }) })],
    [2, "Volume", "The speaker volume from the buttons. It mutes while you talk on the built-in mics, so it can't squeal.", (r, l) => {
      const special = r.seen.prompt ? "Prompt only" : r.seen.radioTones ? "Tones only" : "";
      const zero = r.gain.speaker <= -63;
      if (r.now.speakerMuted) return { s: r.seen.radioTones && !r.seen.prompt && zero ? "Muted" : special || "Muted", look: "warn", door: !!special, shut: !special, out: special ? r.level.speakerOut : QUIET, n: "Muted while you talk on the built-in mics." };
      if (zero) return { s: r.seen.prompt ? "Prompt only" : "Volume at 0", look: "off", door: r.seen.prompt, shut: !r.seen.prompt, out: r.seen.prompt ? r.level.speakerOut : QUIET, n: "The volume is all the way down. Voice prompts still play." };
      // The unit reports it with the boost.
      const v = (r.gain.speaker ?? 0) - (r.fixed?.speaker ?? 0);
      return { rests: true, s: db(v), look: "on", gain: v, out: l + v, n: r.fixed ? "Set with the volume buttons." : "Set with the volume buttons, with the speaker's fixed boost." };
    }],
    [3, "Boost", "A fixed gain for the small speaker, on everything but the voice prompts.", fixedGain("speaker", "The limiter behind it catches what gets too loud.", (l, g, r) => (speakerLive(r) ? l + g : l))],
    [4, "Bass cut", "Takes out the bass, for tests.", (r) => bassCut("spkbass", r.now.speakerBassCut), "spkhp"],
    [5, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => ({ ...limiter(r.seen.limitSpeaker, r.gain.limitSpeaker, "the limit"), out: r.level.speakerOut ?? QUIET })],
  ] },
  { id: "radio", name: "Radio", to: "radio", there: (r) => r.now.radioIn, level: (r) => r.level.radioOut, state: (r) => (r.now.radioBreak ? "Resting" : r.seen.radioKeyed ? "Keyed" : ""), stages: [
    [0, "Send gate", "Opens when there's something to send, and keys the radio.", (r) => ({ s: r.now.radioBreak ? "Resting" : r.seen.radioSending ? "Open" : "Shut", look: r.now.radioBreak ? "bad" : r.seen.radioSending ? "on" : "", door: r.seen.radioSending, shut: !r.seen.radioSending, out: r.seen.radioSending ? r.level.radioSum ?? QUIET : QUIET, n: r.now.radioBreak ? "It sent for 60 s, so it rests for 5 s." : r.seen.radioSending ? "There's something to send." : r.seen.radioReceiving ? "Someone is talking on the radio, so we wait." : "Nothing to send." })],
    [1, "Leveller", "Brings what we send to the loudness the radio needs.", (r, l, talk) => levelled(leveller(r.now.radioSendLevel, r.gain.radioSendLevel, talk), l), "radiotx"],
    [2, "Send gain", "A fixed gain on what we send, behind the leveller.", fixedGain("radioSend", "Turns up or down what the radio sends.", (l, g) => l + g)],
    [3, "Voice filter", "Keeps only the part of the sound a radio carries.", voiceBand("radioband"), "band"],
    [4, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => limiter(r.seen.limitRadio, r.gain.limitRadio, "the limit")],
    [5, "Wait 0.5 s", "Holds the sound back for half a second, so the radio is on the air before the first word.", (r) => ({ s: r.seen.radioKeyed ? "Radio keyed" : "Not keyed", look: r.seen.radioKeyed ? "on" : "", open: r.seen.radioKeyed, shut: !r.seen.radioKeyed, out: r.level.radioOut ?? QUIET, n: r.seen.radioKeyed ? (r.seen.radioSending ? "The radio is keyed." : "Still sending the last half second.") : "The radio isn't keyed." })],
  ] },
  { id: "phone", name: "Cell phone", to: "cell phone", there: (r) => r.now.call, away: "No call", level: (r) => r.level.phoneOut, state: () => "In a call", stages: [
    [3, "Gain", "A fixed gain on the cave line and the radio, toward the phone. Your own voice goes to the phone without it.", fixedGain("toPhone", "Only the phone hears the difference.")],
    [4, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => ({ ...limiter(r.seen.limitPhone, r.gain.limitPhone, "the limit"), out: r.level.phoneOut ?? QUIET })],
  ] },
];
// The data messages between units, too high to hear (Sam, 2026-12-28: "a digital
// information row splitting off the inputs"). They share the cave line's wire but
// skip the audio boxes: codec_bus.cpp takes them off and adds them at 48 kHz,
// src/line/modem.h has the tones. Drawn by drawData(), on a row under the cave line.
const DATA_BUSY = -80; // dBFS: another unit is sending (BUSY_DB in linenet.cpp)
const DATA = {
  in: { id: "data", name: "Data on the cave line", stages: [
    [0, "Data filter", "Lets only the data tones through, which are too high to hear. Speech stays out."],
    [1, "Decoder", "Turns the tones back into ones and zeros: 18.6 kHz is a 1, 19.8 kHz is a 0, 1200 of them a second."],
    [2, "Check", "Every message carries a checksum. If it doesn't add up, the message is thrown away."],
  ] },
  out: { id: "data", name: "Data on the cave line", stages: [
    [4, "Wait turn", "Waits until no other unit is sending."],
    [5, "Tones", "Turns the message into tones too high to hear: 18.6 kHz for a 1, 19.8 kHz for a 0. They're added to the cave line behind the limiter."],
  ] },
};

// Everyone hears everyone except themselves (but for the sidetone, which has its own wire).
const SELF = { cave: "cave", headset: "headset", mics: "none", radio: "radio", phone: "phone", own: "none" };
const MICS = ["headset", "mics"], EARS = ["headset", "speaker"];
// What the connected device has: the Phone has no radio and no cell phone port.
const BRIDGE_ONLY = ["radio", "phone"];
let device = "EchoBridgeV2", INPUTS, OUTPUTS, EDGES;
const isPhone = () => device === "EchoPhoneV2";
function setDevice(dev) {
  device = dev;
  const has = (lane) => !isPhone() || !BRIDGE_ONLY.includes(lane.id);
  INPUTS = ALL_INPUTS.filter(has).map((i) => (isPhone() && i.phoneName ? { ...i, name: i.phoneName, who: i.phoneWho } : i));
  OUTPUTS = ALL_OUTPUTS.filter(has);
  EDGES = INPUTS.flatMap((i) => OUTPUTS.filter((o) => SELF[i.id] !== o.id && !(MICS.includes(i.id) && EARS.includes(o.id))).map((o) => ({ from: i.id, to: o.id, id: `${i.id}-${o.id}` })));
  nodes = null; // draw it anew
  boxes.clear();
  picked = null;
}
// Cases where a voice that is open doesn't go to every output.
const passes = (r, e) => !(EARS.includes(e.to) ? false : e.from === "own" ? r.seen.promptLocal || r.seen.ringIn || r.seen.ringOut : e.from === "radio" && !r.seen.radioReceiving);
// Our own sound coming back: output row -> the canceller in the same input row.
const ECHOES = [["line", 0, 0], ["headset", 1, 2], ["speaker", 2, 3]];

// ---------------------------------------------------------------- the drawing
const W = 1778, TOP = 46, ROW = 98, BOX = { w: 100, h: 74 }, PORT = 136, PITCH = 108;
const IN0 = PORT + 14, INEND = IN0 + 5 * PITCH + BOX.w, OUT0 = W - IN0 - 5 * PITCH - BOX.w;
// The data row sits under the cave line; the rows below it move down one.
const midY = (row) => TOP + ROW * (row === "data" ? 1 : row ? row + 1 : 0) + ROW / 2;
const inX = (col) => IN0 + col * PITCH, outX = (col) => OUT0 + col * PITCH;

// A pair of mics: half-height ports, and the gain and PTT boxes moved left to leave room for the wires to join.
const HALF = { w: 104, h: 35, y: 19.5 }, PAIRED = 2, pairX = (col) => inX(col) - 32;

let nodes = null, picked = null;
const boxes = new Map(); // "in-cave-0" -> { el, stage, row, last: what it showed }
function wire(id, d, voice) {
  return `<g class="fw" id="fw-${id}" ${voice ? `data-v="${voice}"` : ""}><path class="base" d="${d}"/><path class="flow" d="${d}"/></g>`;
}
function box(side, row, lane, k) {
  const [col, name] = lane.stages[k], x = side === "in" ? (lane.pair && k < PAIRED ? pairX(col) : inX(col)) : outX(col), y = midY(row) - BOX.h / 2;
  return `<g class="fbox" id="fb-${side}-${lane.id}-${k}" data-k="${side}-${lane.id}-${k}" tabindex="0" role="button" transform="translate(${x} ${y})"><rect width="${BOX.w}" height="${BOX.h}" rx="9"/><text class="nm" x="50" y="21">${esc(name)}</text><text class="st" x="50" y="41"></text><g class="art" transform="translate(50 58)"></g></g>`;
}
function port(side, row, lane) {
  const x = side === "in" ? (lane.inside ? PORT / 2 + 16 : 0) : W - PORT, y = midY(row) - BOX.h / 2;
  return `<g class="fport" id="fp-${side}-${lane.id}" ${side === "in" ? `data-v="${lane.id}"` : ""} transform="translate(${x} ${y})"><rect class="bg" width="${PORT}" height="${BOX.h}" rx="9"/><rect class="tag" x="0" y="10" width="5" height="${BOX.h - 20}" rx="2.5"/><text class="nm" x="16" y="22">${esc(lane.name)}</text><text class="st" x="16" y="41"></text><rect class="trk" x="16" y="53" width="${PORT - 30}" height="8" rx="3"/><rect class="bar" x="16" y="53" width="0" height="8" rx="3"/></g>`;
}
function halfPort(row, lane, mic, i) {
  return `<g class="fport half" id="fp-in-${lane.id}-${mic.id}" data-v="${lane.id}" transform="translate(0 ${midY(row) + (i ? HALF.y : -HALF.y) - HALF.h / 2})"><rect class="bg" width="${HALF.w}" height="${HALF.h}" rx="8"/><rect class="tag" x="0" y="7" width="5" height="${HALF.h - 14}" rx="2.5"/><text class="nm" x="12" y="17">${esc(mic.name)}</text><text class="st" x="${HALF.w - 6}" y="17" text-anchor="end"></text><rect class="trk" x="12" y="24" width="${HALF.w - 20}" height="5" rx="2"/><rect class="bar" style="height:5px" x="12" y="24" width="0" height="5" rx="2"/></g>`;
}
// What the last message said: as wide as two boxes.
const NOTE = { in: inX(3), out: outX(2), w: PITCH + BOX.w };
const note = (side) => `<g class="fport fnote" id="fn-${side}" transform="translate(${NOTE[side]} ${midY("data") - BOX.h / 2})"><rect class="bg" width="${NOTE.w}" height="${BOX.h}" rx="9"/><text class="st" x="14" y="20">${side === "in" ? "Last message heard" : "Last message sent"}</text><text class="nm" x="14" y="41"></text><text class="st" x="14" y="61"></text></g>`;
function dataRow() {
  const y = midY("data"), y0 = midY(0), xi = PORT + 7, xo = W - PORT - 7;
  let s = wire("in-data-0", `M${xi} ${y0}V${y - 6}Q${xi} ${y} ${xi + 6} ${y}H${inX(0)}`, "data");
  for (const k of [1, 2, 3]) s += wire(`in-data-${k}`, `M${inX(k - 1) + BOX.w} ${y}H${inX(k)}`, "data");
  s += wire("out-data-0", `M${NOTE.out + NOTE.w} ${y}H${outX(4)}`, "data") + wire("out-data-1", `M${outX(4) + BOX.w} ${y}H${outX(5)}`, "data");
  s += wire("out-data-2", `M${outX(5) + BOX.w} ${y}H${xo - 6}Q${xo} ${y} ${xo} ${y - 6}V${y0}`, "data");
  s += `<text class="fdata" x="${PORT - 6}" y="${y - 3}" text-anchor="end">Data messages</text><text class="fdata" x="${PORT - 6}" y="${y + 14}" text-anchor="end">too high to hear</text>`;
  for (const side of ["in", "out"]) s += note(side) + DATA[side].stages.map((_, k) => box(side, "data", DATA[side], k)).join("");
  return s;
}
const curve = (a, b) => {
  const x0 = INEND, x1 = OUT0, m = (x0 + x1) / 2;
  return `M${x0} ${midY(a)}C${m} ${midY(a)} ${m} ${midY(b)} ${x1} ${midY(b)}`;
};
function build() {
  if (nodes) return;
  const H = TOP + ROW * (INPUTS.length + 1) + 4; // one more for the data messages
  let s = `<rect class="body" x="${PORT / 2}" y="6" width="${W - PORT}" height="${H - 12}" rx="26"/>`;
  s += [["Comes in", 0, "start"], ["Cleaned up and levelled", (IN0 + INEND) / 2, "middle"], ["Who hears whom", (INEND + OUT0) / 2, "middle"], ["Made ready to go out", (OUT0 + W - IN0) / 2, "middle"], ["Goes out", W, "end"]].map(([t, x, a]) => `<text class="hd" x="${x}" y="32" text-anchor="${a}">${t}</text>`).join("");
  s = s.replace('x="0" y="32"', `x="${PORT / 2 + 22}" y="32"`).replace(`x="${W}" y="32"`, `x="${W - PORT / 2 - 22}" y="32"`);
  // Our own sound coming back, over the top of its row.
  for (const [k, row, col] of ECHOES) {
    const y = midY(row) - BOX.h / 2 - 9, x1 = W - PORT - 7, x0 = inX(col) + 50;
    s += `<path class="fecho" id="fe-${k}" d="M${x1} ${midY(row)}V${y + 6}Q${x1} ${y} ${x1 - 6} ${y}H${x0 + 6}Q${x0} ${y} ${x0} ${y + 6}V${midY(row) - BOX.h / 2}"/>`;
  }
  INPUTS.forEach((lane, row) => {
    // From box to box; the last piece runs to the wires in the middle.
    const at = [lane.inside ? PORT * 1.5 + 16 : PORT, ...lane.stages.map(([c]) => inX(c) + BOX.w), INEND], to = [...lane.stages.map(([c]) => inX(c)), INEND];
    lane.pair?.forEach((mic, i) => {
      const y = midY(row), my = y + (i ? HALF.y : -HALF.y), x0 = pairX(1) + BOX.w, x1 = inX(2), m = (x0 + x1) / 2;
      s += wire(`in-${lane.id}-${mic.id}0`, `M${HALF.w} ${my}H${pairX(0)}`, lane.id) + wire(`in-${lane.id}-${mic.id}g`, `M${pairX(0) + BOX.w} ${my}H${pairX(1)}`, lane.id) + wire(`in-${lane.id}-${mic.id}1`, `M${x0} ${my}C${m} ${my} ${m} ${y} ${x1} ${y}`, lane.id);
    });
    to.forEach((x, k) => { if (x > at[k] && !(lane.pair && k <= PAIRED)) s += wire(`in-${lane.id}-${k}`, `M${at[k]} ${midY(row)}H${x}`, lane.id); });
  });
  for (const e of EDGES) s += wire(e.id, curve(INPUTS.findIndex((i) => i.id === e.from), OUTPUTS.findIndex((o) => o.id === e.to)), e.from);
  OUTPUTS.forEach((lane, row) => {
    const at = [OUT0, ...lane.stages.map(([c]) => outX(c) + BOX.w)], to = [...lane.stages.map(([c]) => outX(c)), W - PORT];
    to.forEach((x, k) => { if (x > at[k]) s += wire(`out-${lane.id}-${k}`, `M${at[k]} ${midY(row)}H${x}`, ""); });
  });
  for (const [side, lanes] of [["in", INPUTS], ["out", OUTPUTS]])
    lanes.forEach((lane, row) => (s += `<g class="flane" id="fl-${side}-${lane.id}">${lane.pair ? lane.pair.map((mic, i) => halfPort(row, lane, mic, i)).join("") : port(side, row, lane)}${lane.stages.map((_, k) => box(side, row, lane, k)).join("")}</g>`));
  // Sidetone: your own voice, from behind the echo cancel box, under the row and into the Squeal watch and Sidetone boxes.
  {
    const row = 1, y = midY(row) + BOX.h / 2 + 7, x0 = inX(2) + BOX.w + 4, x1 = outX(4) + 50; // the Squeal watch
    s += wire("sidetone", `M${x0} ${midY(row)}V${y - 5}Q${x0} ${y} ${x0 + 5} ${y}H${x1 - 5}Q${x1} ${y} ${x1} ${y - 5}V${midY(row) + BOX.h / 2}`, "headset");
  }
  s += dataRow();
  // The free corner: what a wire looks like when.
  const ky = midY(OUTPUTS.length), kx = OUT0 + 70;
  s += `<g class="fkey">` + [["shut", "Shut"], ["open", "Open, quiet"], ["open live", "Carrying sound"]].map(([c, t], i) => `<g class="fw ${c}" data-v="cave" transform="translate(${kx + i * 178} ${ky - 14})"><path class="base" d="M0 0H44"/><path class="flow" d="M0 0H44" stroke-width="7"/><text x="54" y="5">${t}</text></g>`).join("") +
    `<path class="fecho on" d="M${kx} ${ky + 18}h44"/><text x="${kx + 54}" y="${ky + 23}">Our own sound coming back, for the echo cancelers to take out</text></g>`;
  $("f-map").innerHTML = `<svg viewBox="-2 0 ${W + 4} ${H}" role="group" aria-label="Audio paths through the Echo ${isPhone() ? "Phone" : "Bridge"}">${s}</svg>`;
  nodes = new Map([...$("f-map").querySelectorAll("[id]")].map((e) => [e.id, e]));
  for (const [side, lanes] of [["in", [...INPUTS, DATA.in]], ["out", [...OUTPUTS, DATA.out]]])
    for (const lane of lanes) lane.stages.forEach((stage, k) => boxes.set(`${side}-${lane.id}-${k}`, { el: nodes.get(`fb-${side}-${lane.id}-${k}`), stage, lane, side, art: "", d: null }));
}

// Only touches what changed: this runs 10 times a second.
function set(el, name, v) {
  if (el.getAttribute(name) !== String(v)) el.setAttribute(name, v);
}
function text(el, t) {
  if (el.textContent !== t) el.textContent = t;
}
// Levels fall 60 dB a second at most, so a wire doesn't blink between two words.
const shown = new Map();
function eased(key, v) {
  const x = v == null || Number.isNaN(v) ? QUIET : v, was = shown.get(key) ?? QUIET, now = Math.max(x, was - 6);
  shown.set(key, now < -100 ? QUIET : now);
  return shown.get(key);
}
// The gaps between words are under CARRIES, so the send levellers' light blinked
// (Sam, 2026-12-29). It stays on for a second after a sound.
const heardAt = new Map();
function talking(key, level) {
  if (level > CARRIES) heardAt.set(key, Date.now());
  return Date.now() - (heardAt.get(key) ?? 0) < 1000;
}
function drawWire(id, open, level) {
  const el = nodes.get("fw-" + id);
  const v = open ? eased(id, level) : (shown.set(id, QUIET), QUIET), live = open && v > CARRIES;
  if (el) {
    set(el, "class", `fw ${open ? "open" : "shut"}${live ? " live" : ""}`);
    if (live) set(el.lastElementChild, "stroke-width", (3 + 7 * Math.min(1, (v - CARRIES) / 45)).toFixed(1));
  }
  return live;
}
function art(d) {
  // Seen from the front: mic A is on the speaker side, the right (selftest beam, see
  // drawBeam() in tests.js), so negative angles, toward mic A, point right.
  if (d.beam != null) return [-60, -30, 0, 30, 60].map((a) => `<path class="${a === d.beam ? "hi" : "lo"}" transform="translate(0 9) rotate(${-a})" d="M0 0V-17"/>`).join("");
  if (d.band) return `<path class="${d.look === "on" ? "hi" : "lo"}" d="${d.band[1] || !d.band[0] ? "M-34 8L-24 -4H24L34 8" : "M-34 8L-20 -4H34"}"/>`;
  if (d.door != null) return `<path class="lo" d="M-34 0H-12M12 0H34"/><path class="${d.door ? "hi" : "no"}" d="${d.door ? "M-12 0H12" : "M0 -9V9"}"/>`;
  if (d.fill != null) return `<rect class="trk" x="-38" y="-5" width="76" height="10" rx="3"/><rect class="${d.look === "warn" ? "dn" : "up"}" x="-38" y="-5" width="${(76 * Math.min(1, d.fill)).toFixed(1)}" height="10" rx="3"/>`;
  if (d.gain != null) {
    const w = Math.max(0, Math.min(38, (Math.abs(d.gain) / 30) * 38));
    return `<rect class="trk" x="-38" y="-4" width="76" height="8" rx="3"/><rect class="${d.gain > 0 ? "up" : "dn"}" x="${d.gain > 0 ? 0 : -w}" y="-4" width="${w.toFixed(1)}" height="8"/><path class="mid" d="M0 -7V7"/>`;
  }
  return "";
}
function drawBox(key, d) {
  const b = boxes.get(key), sw = b.stage[4];
  if (sw && !isOn(sw)) d = { ...d, s: "Off", look: "off", gain: null, n: normally(sw) ? "Switched off." : "Switched off, as normal." };
  b.d = d;
  set(b.el, "class", `fbox ${d.look || ""}${sw && isChanged(sw) ? " mine" : ""}${picked === key ? " picked" : ""}`);
  text(b.el.children[2], d.s);
  const a = art(d);
  if (a !== b.art) b.el.children[3].innerHTML = b.art = a;
}
function drawPort(side, lane, r, there, level) {
  const el = nodes.get(`fp-${side}-${lane.id}`), v = eased(`p-${side}-${lane.id}`, level);
  text(el.children[3], there ? lane.state(r) || lvl(v) : lane.away || "Not plugged in");
  set(el.children[5], "width", there ? (Math.max(0, Math.min(1, (v + 70) / 70)) * (PORT - 30)).toFixed(1) : 0);
  set(el, "class", `fport${there && v > CARRIES ? " live" : ""}`);
}
function drawPair(lane, r, waiting) {
  const open = !waiting && r.seen.builtInOpen;
  for (const mic of lane.pair) {
    const id = `in-${lane.id}-${mic.id}`, el = nodes.get("fp-" + id), v = eased("p-" + id, mic.level(r));
    text(el.children[3], lvl(v).replace("FS", ""));
    set(el.children[5], "width", (Math.max(0, Math.min(1, (v + 70) / 70)) * (HALF.w - 20)).toFixed(1));
    set(el, "class", `fport half${v > CARRIES ? " live" : ""}`);
    drawWire(id + "0", true, mic.level(r));
    drawWire(id + "g", true, mic.level(r));
    drawWire(id + "1", open && mic.used(r), mic.level(r));
  }
}
// Goes along a row. Returns whether it is open at the end, and how loud.
function drawLane(side, lane, r, start, waiting) {
  const there = lane.there(r);
  let open = there, level = start;
  set(nodes.get(`fl-${side}-${lane.id}`), "class", `flane${there ? "" : " away"}`);
  drawWire(`${side}-${lane.id}-0`, open, level);
  const quiet = r.now.quietListen, buffer = lane.stages.findIndex((x) => x[1] === "Buffer");
  lane.stages.forEach(([, , , f], k) => {
    // In quiet mode only the radio's bass cut and the buffers run.
    const rest = quiet && !(side === "in" && k <= buffer && (k === buffer || lane.id === "radio"));
    const d = rest ? { s: "Resting", look: "", n: RESTS, shut: !(side === "in" && k < buffer) } : waiting ? { s: "Waiting", look: "", n: waiting } : f(r, level ?? QUIET, talking(`${side}-${lane.id}-${k}`, level));
    if (d.rests && d.look === "on" && !(shown.get(`${side}-${lane.id}-${k}`) > CARRIES)) d.look = "";
    if (d.shut || (waiting && !rest)) open = false;
    if (d.open) open = there;
    if (d.out !== undefined) level = d.out;
    drawBox(`${side}-${lane.id}-${k}`, d);
    drawWire(`${side}-${lane.id}-${k + 1}`, open, level);
  });
  return { open, level: level ?? QUIET };
}
const words = (list) => (list.length < 2 ? list.join("") : list.slice(0, -1).join(", ") + " and " + list.at(-1));

function draw(r) {
  build();
  learnSwitches(r);
  drawChanged();
  const ringing = r.level.caveClean == null && (r.seen.ringOut || r.seen.ringIn);
  const waiting = ringing ? "A ring replaces everything until it's over." : r.now.loopback ? "The phone's loopback test replaces the mix." : "";
  const ends = {}, heardBy = {};
  for (const lane of INPUTS) {
    if (lane.pair) drawPair(lane, r, waiting);
    else drawPort("in", lane, r, lane.there(r), lane.level(r));
    const e = drawLane("in", lane, r, lane.level(r), waiting && !lane.inside ? waiting : "");
    if (lane.inside) e.open = r.seen.prompt || r.seen.ringIn || r.seen.ringOut, e.open || (e.level = QUIET), drawWire("in-own-0", e.open, e.level);
    ends[lane.id] = e;
    heardBy[lane.id] = [];
  }
  const into = {};
  for (const e of EDGES) {
    const from = ends[e.from], to = OUTPUTS.find((o) => o.id === e.to);
    e.live = drawWire(e.id, from.open && to.there(r) && passes(r, e), from.level);
    into[e.to] = Math.max(into[e.to] ?? QUIET, e.live || from.open && passes(r, e) ? from.level : QUIET);
  }
  for (const lane of OUTPUTS) {
    const start = lane.id === "cave" && r.level.caveSum != null ? r.level.caveSum : into[lane.id];
    const direct = waiting && EARS.includes(lane.id); // a ring sound skips the boxes
    const e = drawLane("out", lane, r, start, waiting);
    if (direct) for (let k = 0; k <= lane.stages.length; k++) drawWire(`out-${lane.id}-${k}`, lane.there(r), lane.level(r));
    drawPort("out", lane, r, lane.there(r), lane.level(r));
    if (e.open || direct) for (const x of EDGES) if (x.to === lane.id && x.live) heardBy[x.from].push(lane.to);
  }
  // The only way you hear yourself: not through the wires in the middle.
  if (drawWire("sidetone", !waiting && r.now.headsetIn && r.seen.sidetone, r.level.headsetClean)) heardBy.headset.push("your own earpiece");
  for (const [k] of ECHOES) set(nodes.get("fe-" + k), "class", `fecho${!waiting && r.now[k + "On"] && r.seen[k + "Echo"] ? " on" : ""}`);
  drawData(r);
  drawSummary(r, heardBy, ends);
  drawPicked();
}
// A message is over in half a second, so what it did stays up a little longer.
let counts = null, checked = { until: 0, good: true }, sentUntil = 0;
function drawData(r) {
  const now = Date.now(), { rep, heard, sent } = dataNow(), { dataFrames: good, dataBad: bad } = r.count;
  if (counts && (good > counts.good || bad > counts.bad)) checked = { until: now + 1500, good: good > counts.good, own: now < sentUntil + 1000 };
  counts = { good, bad };
  if (r.seen.dataOut) sentUntil = now + 500;
  const band = eased("data", r.dataBand), sending = now < sentUntil, tones = band > DATA_BUSY, others = tones && !sending;
  const line = (id, live) => (set(nodes.get("fw-" + id), "class", `fw open${live ? " live" : ""}`), live && set(nodes.get("fw-" + id).lastElementChild, "stroke-width", 6));
  const fresh = now < checked.until;
  drawBox("in-data-0", { s: "Over 16.5 kHz", look: tones ? "on" : "", band: [true, false], n: `The data band is at ${lvl(r.dataBand)}. Over ${lvl(DATA_BUSY)} counts as somebody sending.` });
  drawBox("in-data-1", { s: tones ? (sending ? "Our own" : "Decoding") : "Listening", look: tones ? "on" : "", n: tones ? (sending ? "It hears our own message on the line, which proves that it went out." : "Something is in the data band: a message from another unit, or noise.") : "No tones on the line." });
  drawBox("in-data-2", { s: fresh ? (checked.good ? "Good" : "Broken") : `${good} good`, look: fresh ? (checked.good ? "on" : "warn") : "", n: `Since it started: ${good} good and ${bad} broken, our own included.` });
  const muted = rep?.data.muted, off = rep && !rep.data.auto;
  drawBox("out-data-0", { s: sending ? "Our turn" : others ? "Line busy" : "Line free", look: sending ? "on" : "", door: !others, n: others ? "Another unit is sending. A message of ours would wait." : `The line is free.${off ? " The regular messages are switched off." : ""}${muted ? " Another unit asked us to ignore the line for a moment." : ""}` });
  drawBox("out-data-1", { s: sending ? "Sending" : "Nothing", look: sending ? "on" : "", n: sending ? "Sending a message." : "Nothing to send right now." });
  line("in-data-0", tones), line("in-data-1", tones), line("in-data-2", tones), line("in-data-3", fresh && checked.good);
  for (const k of [0, 1, 2]) line(`out-data-${k}`, sending);
  for (const [side, m, live] of [["in", heard, fresh && checked.good && !checked.own], ["out", sent, sending]]) {
    const el = nodes.get("fn-" + side), ago = m?.at == null ? "" : now - m.at < 1500 ? "Just now" : `${span(now - m.at)} ago`;
    text(el.children[2], m ? m.what + (side === "in" && m.good ? ` from ${m.id}` : "") : "None yet");
    text(el.children[3], m ? [ago || "Before the restart", m.good && `${m.len} bytes`, side === "in" && m.level != null && lvl(m.level)].filter(Boolean).join(" · ") : "");
    set(el, "class", `fport fnote${live ? " live" : ""}`);
  }
}
function drawSummary(r, heardBy, ends) {
  const echoOnly = r.seen.echoDecides && !r.seen.caveGateOpen; // what the cave line lets through then is us
  const talking = INPUTS.filter((i) => heardBy[i.id].length && !(i.id === "cave" && echoOnly)).map((i) => `<li data-v="${i.id}"><i></i><b>${esc(i.who)}</b> → ${esc(words(heardBy[i.id]))}</li>`);
  if (!talking.length) {
    const mic = MICS.find((m) => ends[m].open);
    talking.push(`<li>${r.seen.ringOut ? "Ringing the cave line." : r.seen.ringIn ? "A ring is coming in." : r.now.selfTest ? "Playing the self-test sound." : mic ? `Your ${mic === "headset" ? "headset mic is" : "mics are"} open, but quiet.` : r.now.quietListen ? "Quiet mode: only listening, and keeping the last quarter second." : "Nobody is talking."}</li>`);
  }
  const h = talking.join("");
  if ($("f-now").dataset.h !== h) $("f-now").innerHTML = $("f-now").dataset.h = h;
}
function drawPicked() {
  const b = boxes.get(picked), el = $("f-info");
  const h = b ? `<b>${esc(b.lane.name)}, ${b.side === "in" ? "coming in" : "going out"}: ${esc(b.stage[1])}</b><span>${esc(isPhone() ? b.stage[2].replace(", or in a hands-free cell call", "") : b.stage[2])}</span><span class="nw">${esc(b.d?.n || "")}</span>${switchHtml(b.stage[4])}` : `<span>Click a box to see what it's for and what it's doing, and to get its sliders. Double-click it to switch it off or on.</span>`;
  if (el.dataset.h !== h) el.innerHTML = el.dataset.h = h;
}
function switchHtml(id) {
  if (!id) return "<span>This one can't be switched off.</span>";
  const { tune, phoneAlso } = SWITCHES[id], also = isPhone() ? phoneAlso ?? SWITCHES[id].also : SWITCHES[id].also, own = saved(id)?.own, word = (on) => (on ? "on" : "off");
  let def = "A restart puts it back to normal.";
  if (own != null) def = normally(id) === own > 0.5 ? `Normally ${word(own)}.` : `Your default is ${word(!own)}. <button class="link" data-own="${tune}">Back to the built-in ${word(own)}</button>`;
  return `<span class="row"><button class="small" data-switch="${id}">Switch ${isOn(id) ? "off" : "on"}</button>${own != null && isOn(id) !== normally(id) ? `<button class="small" data-keep="${tune}">Make default</button>` : ""}<span>${also ? `Goes for ${also}. ` : ""}${def}</span></span>`;
}
function drawChanged() {
  const n = changed().length + tunedNames().length;
  $("f-normal").hidden = !n;
  text($("f-normal"), `Back to normal (${n} changed)`);
}
function pick(key) {
  boxes.get(picked)?.el.classList.remove("picked");
  picked = picked === key ? null : key;
  boxes.get(picked)?.el.classList.add("picked");
  drawPicked();
  $("f-tune").hidden = true;
  askTunes();
}

// ---------------------------------------------------------------- the sliders
// Under the drawing for the picked box (Sam, 2026-12-28: "a slider down below that
// allows us to adjust the targets directly", "Targets, speed, etc."). Box -> [the unit's name for it
// (SETTINGS in src/audio/tuning.cpp, which has the limits too), what it is, least, most, step, unit, a hint].
// A restart puts them back to the unit's defaults. "Make default" changes those (Sam, 2026-12-28); the
// cave line's target is then also the Settings tab's loudness.
// Every leveller has the same ten.
const levellerTunes = (id, most = -10, least = -30) => [
  [`${id}.target`, "Target", least, most, 1, "dBFS", "Where the loudest syllables should land."],
  [`${id}.attack`, "Attack", 0, 500, 4, "ms", "How fast it turns down when the talk is too loud. 0 is at once; slower sounds smoother, but lets loud starts through."],
  [`${id}.speed`, "Turn-up speed", 1, 120, 1, "dB/s", "How fast it gets louder again."],
  [`${id}.wait`, "Wait first", 0, 5, 0.1, "s", "How long the talk has to be too quiet before it turns up."],
  [`${id}.start`, "Starting gain", -30, 30, 1, "dB", "The gain after a restart, before anyone talks. Moving this also sets the gain now, so you hear it."],
  [`${id}.least`, "Least gain", -30, 30, 1, "dB", "It never turns down past this. Over 0 it always makes things louder, hiss too."],
  [`${id}.most`, "Most gain", -30, 30, 1, "dB", "It never turns up past this. Wins if it's set below the least gain."],
  [`${id}.clicks`, "Ignore clicks", 10, 200, 10, "ms", "Sounds up to this long don't turn it down."],
  [`${id}.hiss`, "Talk over hiss", 0, 30, 1, "dB", "Only sound this far over the background noise turns it up."],
  [`${id}.gate`, "Ignore below", -70, -20, 1, "dBFS", "Sound under this never turns it up."],
];
const limit = (id, n = "Nothing goes out louder than this.") => [`${id}.limit`, "Limit", -24, -1, 1, "dBFS", n];
const from = (id, hint) => [`${id}.from`, "Cut below", 50, 1000, 10, "Hz", hint];
const bass = (id) => [from(id, "Takes out the sound under this. Double-click the box to switch the filter on.")];
const band = (id) => [from(id, "Higher sounds thinner, lower lets more hum through."), [`${id}.to`, "Cut above", 2000, 7000, 100, "Hz", "Lower sounds duller, higher lets more hiss through."]];
const TUNES = {
  "in-radio-0": bass("radiobass"),
  "out-cave-1": band("caveband"),
  "out-headset-1": bass("hsbass"),
  "out-speaker-3": bass("spkbass"),
  "out-radio-3": band("radioband"),
  "in-cave-3": levellerTunes("cavein"),
  "in-cave-4": [["cavegate.over", "Opens at", 3, 30, 1, "dB over the hiss", "Higher keeps more hiss out, but cuts quiet callers."], ["cavegate.duck", "Our echo down by", 0, 40, 1, "dB", "How far it turns the line down while it hears only our own echo."]],
  "in-headset-3": levellerTunes("headset"),
  "in-mics-4": [...levellerTunes("mics"), ["mics.press", "Hold after PTT", 0, 1000, 10, "ms", "Keeps the gain still this long after you press PTT, so the button's thump doesn't turn it down."], ["mics.release", "Undo at PTT release", 0, 500, 10, "ms", "When you let go of PTT, the gain goes back to what it was this long before, so the button's pop doesn't count."]],
  "in-radio-2": [["radiogate.early", "Holds back", 0, 200, 10, "ms", "Longer saves more of a soft first syllable, but you hear the radio that much later. 0 is no delay."]],
  "in-radio-3": [["radiogate.opens", "Opens at", -65, -20, 1, "dBFS", "Lower lets quieter radios in, and more hiss."]],
  "in-radio-4": levellerTunes("radioin"),
  "out-cave-0": levellerTunes("cave", -9, -24),
  "out-cave-2": [limit("cave", "Over −6 the echo on the line comes back distorted, and the echo cancel can't remove that.")],
  "out-headset-2": [limit("headset")],
  "out-speaker-4": [limit("speaker")],
  "out-radio-1": levellerTunes("radio", -6),
  "out-radio-4": [limit("radio")],
  "out-phone-1": [limit("phone")],
  // The fixed gains
  "in-headset-0": [["gain.headset", "Gain", 0, 40, 1, "dB", "Higher makes quiet talkers clearer, but loud ones can clip. The sidetone changes with it. The echo cancel needs a moment to learn again."]],
  "in-mics-0": [["gain.mics", "Gain", 0, 40, 1, "dB", "Higher makes quiet talkers clearer, but the speaker can overload the mics, and then the echo comes back. The echo cancel needs a moment to learn again."]],
  "in-phone-1": [["gain.callin", "Gain", -20, 20, 1, "dB", "How loud the phone's caller goes to the cave line. The cave line's leveller evens out part of it."]],
  "out-speaker-0": [["gain.prompts", "Gain", 0, 20, 0.5, "dB", "How loud the voice prompts are on the speaker. Over about 11 dB the limiter works on the loudest parts."]],
  "out-speaker-2": [["gain.speaker", "Boost", 0, 24, 1, "dB", "Lower is quieter at every volume setting, and keeps the limiter from working so hard."]],
  "out-radio-2": [["gain.radio", "Gain", -20, 20, 1, "dB", "Lower if the radio sends distorted, higher if others hear you too quietly."]],
  "out-phone-0": [["gain.callout", "Gain", -20, 20, 1, "dB", "How loud the cave line and the radio are for the phone's caller."]],
};
let tuned = null; // name -> { now, normal, own: the firmware's (null: it can't save them yet) }, as the unit last said
const isTuned = (name) => Math.abs(tuned[name].now - tuned[name].normal) > 0.05;
const tunedNames = () => (tuned ? Object.keys(tuned).filter((n) => !n.endsWith(".on") && isTuned(n)) : []);
function learnTunes(line) {
  tuned ??= {};
  for (const [, name, now, normal, own] of line.matchAll(/([a-z]+\.[a-z]+)=(-?[\d.]+)\/(-?[\d.]+)(?:\/(-?[\d.]+))?/g)) tuned[name] = { now: +now, normal: +normal, own: own == null ? null : +own };
}
const num = (v) => `${v < 0 ? "−" : ""}${+Math.abs(v).toFixed(1)}`;
let tuneNote = "";
function drawTunes() {
  const list = TUNES[picked], el = $("f-tune");
  el.hidden = !list;
  if (!list) return;
  if (!tuned || tuneNote) return (el.innerHTML = `<p>${esc(tuneNote || "Asking the unit for its settings…")}</p>`);
  el.innerHTML = list.filter(([name]) => tuned[name]).map(([name, what, least, most, step, unit, hint]) => {
    const { now, own } = tuned[name], id = `f-t-${name.replace(".", "-")}`;
    return `<div class="range" title="${esc(hint)}"><label for="${id}">${esc(what)}</label><input type="range" id="${id}" data-tune="${name}" min="${Math.min(least, now)}" max="${Math.max(most, now)}" step="${step}" value="${now}"><output for="${id}"></output>${own == null ? "" : `<button class="small" data-keep="${name}">Make default</button>`}<small>${esc(hint)} <span data-def="${name}"></span></small></div>`;
  }).join("") + (list.every(([name]) => tuned[name]) ? "" : "<p>This box has more sliders with newer firmware in the unit. Update it on the Update tab.</p>");
  for (const i of el.querySelectorAll("input")) showTune(i);
}
function showTune(input) {
  const t = TUNES[picked]?.find(([name]) => name === input.dataset.tune);
  if (!t) return;
  input.nextElementSibling.textContent = `${num(+input.value)} ${t[5]}`;
  input.nextElementSibling.classList.toggle("mine", isTuned(t[0]));
  const { normal, own } = tuned[t[0]], row = input.parentElement, n = (v) => num(Math.round(v / t[4]) * t[4]);
  const mine = own != null && Math.abs(normal - own) > 0.05;
  const b = row.querySelector("[data-keep]");
  if (b) b.disabled = !isTuned(t[0]);
  row.querySelector("[data-def]").innerHTML = mine ? `Your default is ${n(normal)}. <button class="link" data-own="${t[0]}">Back to the built-in ${n(own)}</button>` : `Normally ${n(normal)}.`;
}
const awake = () => Date.now() - lastAt <= 1500;
// A filter that isn't as the firmware starts it may be the unit's own default: ask, once, or
// "Back to normal" would undo that.
let asked = false;
async function askDefaults() {
  const l = link();
  if (tuned || asked || !l || dozing() || ![...known].some(([id, on]) => SWITCHES[id].tune && on !== (SWITCHES[id].normal ?? true))) return;
  asked = true;
  try {
    await l.send("tune\r");
    const [line] = await l.waitFor(/TUNE .*/, 2500);
    learnTunes(line);
    drawChanged();
  } catch {} // older firmware: it can't save them
}
// Asked at every pick, so it's right after changes on the Terminal tab too.
async function askTunes() {
  if (!TUNES[picked]) return;
  const l = link(), key = picked;
  tuneNote = !l ? "This is sample data. Connect a unit to get its sliders." : !awake() ? "The unit is asleep or not answering. Wake it with a button, then click the box again." : "";
  drawTunes();
  if (tuneNote) return;
  try {
    await sendQueue;
    await l.send("tune\r");
    const [line] = await l.waitFor(/TUNE .*|unknown command "tune.*/, 2500);
    if (/^unknown/.test(line)) tuneNote = "Sliders need newer firmware in the unit. Update it on the Update tab.";
    else learnTunes(line);
  } catch {
    tuneNote = "The unit didn't answer. Click the box again.";
  }
  if (picked === key) drawTunes();
  drawChanged();
}
// While a slider moves, only its newest value goes out, a few times a second, so
// you hear it as you drag.
let sendQueue = Promise.resolve();
const waiting = new Map(); // command -> value still to send
function sendTune(cmd, v) {
  const queued = waiting.has(cmd);
  waiting.set(cmd, v);
  if (queued) return;
  sendQueue = sendQueue.then(async () => {
    const value = waiting.get(cmd);
    waiting.delete(cmd);
    const l = link();
    if (!l || !awake()) return say("The unit is asleep or not answering. Wake it with a button, then try again.");
    await l.send(`${`${cmd} ${value}`.trim()}\r`);
    await new Promise((r) => setTimeout(r, 120)); // the console reads one line at a time
  }).catch(() => say("The unit didn't answer. Try again."));
}
function moveTune(input) {
  const name = input.dataset.tune, v = +input.value;
  tuned[name].now = v;
  showTune(input);
  drawChanged();
  say("");
  sendTune(`tune ${name}`, v);
}
// The value now becomes the unit's default, or its default goes back to the firmware's own.
async function keepTune(name, keep) {
  say("");
  sendTune(`tune ${keep ? "save" : "clear"} ${name}`, "");
  await sendQueue;
  askTunes(); // what the unit really kept
}
function resetTunes() {
  for (const name of tunedNames()) sendTune(`tune ${name}`, (tuned[name].now = tuned[name].normal));
  drawTunes();
}

// ---------------------------------------------------------------- switching
let link = () => null, dozing = () => false; // the connected unit's, from monitor.js
let settling = 0, busy = false; // reports made before the unit got the command still show the old state
const say = (t) => { $("f-msg").className = `msg${t ? " note" : ""}`; text($("f-msg"), t); };
async function switchTo(ids, wanted) {
  if (busy || !ids.length) return;
  const l = link();
  if (!l) return say("This is sample data. Connect a unit to switch its steps off and on.");
  if (Date.now() - lastAt > 1500) return say("The unit is asleep or not answering. Wake it with a button, then try again.");
  busy = true;
  say("");
  try {
    for (const id of ids) {
      const { off, back } = SWITCHES[id], on = wanted(id);
      const cmd = !on ? off : typeof back === "string" ? back : await back(l);
      settling = Date.now() + 600;
      await l.send(cmd + "\r");
      settling = Date.now() + 600;
      known.set(id, on);
      switched.add(id);
      if (ids.length > 1) await new Promise((r) => setTimeout(r, 60)); // the console reads one line at a time
    }
  } catch {
    say("The unit didn't answer. Try again.");
  }
  busy = false;
  if (last && visible()) draw(last);
}
const flip = (id) => id && switchTo([id], (x) => !isOn(x));

// ---------------------------------------------------------------- reports
let last = null, lastAt = 0, held = false;
const visible = () => !$("p-paths").hidden;
// One report from the unit (or the sample, whose recording has no data messages:
// those come from the Cave line tab's sample).
export function takePaths(r, dev = "EchoBridgeV2") {
  if (dev !== device) setDevice(dev), ($("f-tune").hidden = true);
  if (!link()) {
    const { rep } = dataNow(), d = rep?.data;
    r = { ...r, dataBand: d?.sending ? -38 : -116, seen: { ...r.seen, dataOut: !!d?.sending }, count: { ...r.count, dataFrames: rep ? rep.heard + rep.cameBack : 0, dataBad: rep?.broken ?? 0 } };
  }
  last = r;
  lastAt = Date.now();
  $("f-body").hidden = false;
  if (!held && visible()) draw(r), askDefaults();
  status();
}
// The unit restarted, so everything is back to normal.
export function pathsRestarted() {
  squeals = null;
  known.clear();
  switched.clear();
  tuned = null;
  asked = false;
  $("f-tune").hidden = true;
}
export function clearPaths() {
  last = null;
  shown.clear();
  known.clear();
  switched.clear();
  counts = null;
  squeals = null;
  squealUntil = 0;
  tuned = null;
  asked = false;
  $("f-tune").hidden = true;
  say("");
  hold(false);
  $("f-body").hidden = true;
}
function status() {
  const age = last ? Date.now() - lastAt : 0, stale = !held && age > 1500;
  text($("f-stale"), held ? "Held. The unit goes on." : stale ? `Nothing for ${Math.round(age / 1000)} s: the unit is asleep, or it stopped answering.` : "");
  $("f-map").classList.toggle("still", held || stale);
}
function hold(yes) {
  held = yes;
  $("f-hold").textContent = held ? "Go on" : "Hold";
  $("f-hold").setAttribute("aria-pressed", String(held));
  if (!held && last && visible()) draw(last);
  status();
}
export function initPaths(getLink, isDozing) {
  setDevice(device);
  link = getLink;
  dozing = isDozing;
  $("f-normal").addEventListener("click", () => (resetTunes(), switchTo(changed(), normally)));
  $("f-tune").addEventListener("input", (e) => moveTune(e.target));
  for (const el of [$("f-tune"), $("f-info")]) el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-keep],[data-own]")?.dataset;
    if (b) keepTune(b.keep ?? b.own, !!b.keep);
  });
  $("f-info").addEventListener("click", (e) => flip(e.target.closest("[data-switch]")?.dataset.switch));
  $("f-hold").addEventListener("click", () => hold(!held));
  const boxOf = (e) => e.target.closest(".fbox")?.dataset.k;
  $("f-map").addEventListener("click", (e) => boxOf(e) && pick(boxOf(e)));
  $("f-map").addEventListener("dblclick", (e) => {
    const k = boxOf(e);
    if (!k) return;
    if (picked !== k) pick(k); // its two clicks picked it and let go again
    flip(boxes.get(k).stage[4]);
  });
  $("f-map").addEventListener("keydown", (e) => {
    if ((e.key !== "Enter" && e.key !== " ") || !boxOf(e)) return;
    e.preventDefault();
    pick(boxOf(e));
  });
  setInterval(() => visible() && status(), 500);
}
