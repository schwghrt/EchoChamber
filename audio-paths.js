// Audio paths tab (Sam, 2026-12-28: "some way to visualize the audio paths and
// when they're open and what everything is doing in the path"): a live drawing
// of the Bridge. Every input is a row on the left, every output a row on the
// right, with the boxes its sound goes through in the order the firmware runs
// them (mixSamples() and around it, src/audio/audio.cpp). The wires between show
// who hears whom.
//
// It draws the same reports as the Audio tab (MSG_LOOP, 10 a second, see
// audio-loop.js); that tab has every number, this one the picture.
//
// A wire is shut (thin, gray), open but quiet (thin, in its voice's color) or
// carrying sound (thick and moving; thicker is louder).

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const QUIET = -Infinity;
const CARRIES = -50; // dBFS: louder than this counts as sound, below is hiss
const db = (v) => `${v >= 0.05 ? "+" : v <= -0.05 ? "−" : ""}${Math.abs(v).toFixed(Math.abs(v) < 9.95 ? 1 : 0)} dB`;
const size = (v) => `${Math.abs(v).toFixed(0)} dB`;
const lvl = (v) => (v == null || v <= -90 ? "silent" : `${v < -0.5 ? "−" : ""}${Math.abs(v).toFixed(0)} dBFS`);

// ---------------------------------------------------------------- the boxes
// f(r, level in) -> { s: state (about 13 letters fit), look, gain: dB for the bar,
// door / band / beam: what is drawn instead of it, shut: nothing gets past,
// out: level behind it (as it came in if left out), n: the words under the drawing }
// Looks as on the Audio tab: on = doing its job, warn = held back or turned
// down, bad = a fault, off = switched off, "" = ready but idle.

function leveller(on, gain, sounds, why) {
  if (!on || gain == null) return { s: "Off", look: "off", n: "Switched off: the sound goes on as it is." };
  const s = gain > 0.5 ? `Boost ${db(gain)}` : gain < -0.5 ? `Down ${size(gain)}` : "As it is";
  return { s, look: why ? "warn" : sounds ? "on" : "", gain, n: why || (sounds ? (gain > 0.5 ? "Making it louder." : gain < -0.5 ? "Making it quieter." : "Already the right level.") : "Nobody is talking, so it holds this setting.") };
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
const micSqueal = (r, open, notch, hz) => (!open || !r.now.radioRoom || notch ? squeal(r, notch, hz)
  : r.gain.radioRoomDuck <= -0.5 ? { s: `Radio −${size(r.gain.radioRoomDuck)}`, look: "warn", gain: r.gain.radioRoomDuck, n: "The mic only hears our own sound from a radio in the room, so it's turned down." }
  : { s: "Radio nearby", look: "warn", n: "A radio in the room plays our own sound back into the mic. You're louder, so you get through." });
const bassCut = (on, n = "Switched off, as normal.") => ({ s: on ? "On" : "Off", look: on ? "on" : "off", band: [on, false], n: on ? "Taking out everything below 300 Hz." : n });
const voiceBand = (r) => ({ s: r.now.voiceBand ? "300–3400 Hz" : "Off", look: r.now.voiceBand ? "on" : "off", band: [r.now.voiceBand, r.now.voiceBand], n: r.now.voiceBand ? "Lets only the voice band through." : "Switched off." });
const talkDoor = (r, open, other) => ({
  s: open ? (r.seen.ptt ? "Talk pressed" : "Hands-free") : "Shut", look: open ? "on" : "", door: open, shut: !open,
  n: open ? (r.seen.ptt ? "Talk is pressed, so this mic is open." : "Open for the cell call without pressing Talk.") : other ? other : "Press Talk to open it.",
});

// ---------------------------------------------------------------- the rows
// Stages: [column 0..4, name, what it's for, f]. A voice keeps its color all
// the way. echo: which output comes back into this input.
const INPUTS = [
  { id: "cave", name: "Cave line", who: "The cave line", there: () => true, level: (r) => r.level.caveIn, state: (r) => (r.seen.ringIn ? "Ringing in" : r.seen.lineCheck ? "Line check" : r.now.noPhones ? "No phones on it" : ""), stages: [
    [0, "Echo cancel", "What we send down the wire comes back up it. This takes our own sound out again.", (r) => ({ ...canceller(r, "line", true, "the cave line") })],
    [1, "Mute", "Keeps noises that aren't speech off every output: our own line check, and noises another unit warned us about.", (r) => ({ s: r.seen.caveMuted ? "Muted" : "Not needed", look: r.seen.caveMuted ? "warn" : "", door: !r.seen.caveMuted, shut: r.now.caveMuted, out: r.level.caveClean ?? QUIET, n: r.seen.caveMuted ? "Muted until the noise is over." : "The sound goes straight through." })],
    [2, "Leveller", "Brings every caller to the same loudness, however long the wire.", (r, l) => levelled(leveller(r.now.levellersOn, r.gain.caveLevel, r.seen.caveGateOpen, r.now.caveHold ? "Held still after a ring." : r.seen.echoDecides ? "What comes in is mostly our own echo, so it doesn't turn that up." : ""), l)],
    [3, "Gate", "Keeps the hiss of the idle line out. It opens for a voice.", (r) => {
      const out = r.level.caveMix ?? QUIET;
      if (!r.now.caveGateOn) return { s: "Always open", look: "off", door: true, out, n: "The gate is switched off, so everything gets through." };
      if (r.seen.caveGateOpen) return { s: "Open", look: "on", door: true, out, n: "There's a voice on the line." };
      if (r.seen.echoDecides) return { s: "Our echo", look: "warn", gain: r.gain.caveGate, out, n: `It's our own echo, so it's turned down by ${size(r.gain.caveGate ?? 0)}.` };
      return { s: "Shut", look: "", door: false, shut: true, out: QUIET, n: `Opens above ${lvl(r.level.gateThreshold)}. The line is at ${lvl(r.level.caveClean)}.` };
    }],
    [4, "Squeal cut", "Finds a squeal (a single steady tone) and cuts it out.", (r) => squeal(r, r.now.caveNotch, r.notchHz.cave)],
  ] },
  { id: "headset", name: "Headset mic", who: "You (headset mic)", there: (r) => r.now.headsetIn, level: (r) => r.level.headsetRaw, state: () => "", stages: [
    [0, "Talk", "The mic only goes on while you press Talk, or in a hands-free cell call.", (r) => talkDoor(r, r.seen.headsetMicOpen)],
    [2, "Echo cancel", "The mic hears the earpiece. This takes that out again.", (r) => ({ ...canceller(r, "headset", r.seen.headsetMicOpen, "the earpiece"), out: r.level.headsetClean ?? QUIET })],
    [3, "Leveller", "Brings your voice to the right loudness.", (r, l) => levelled(leveller(r.now.levellersOn, r.gain.headsetMicLevel, r.seen.headsetMicOpen && l > CARRIES), l)],
    [4, "Squeal cut", "Finds a squeal (a single steady tone) and cuts it out. Also turns the mic down when it only hears our own sound from a radio in the room.", (r) => ({ ...micSqueal(r, r.now.headsetIn && r.now.micOpen, r.now.headsetIn && r.now.micNotch, r.notchHz.mic), out: r.now.headsetIn ? r.level.micMix : QUIET })],
  ] },
  { id: "mics", name: "Built-in mics", who: "You (built-in mics)", there: (r) => !r.now.headsetIn, away: "Headset instead", level: (r) => Math.max(r.level.micA ?? QUIET, r.level.micB ?? QUIET), state: () => "", pair: [
    // Two mics (Sam, 2026-12-28): each has its own port and wire up to where the beam adds them.
    { id: "a", name: "Mic A", level: (r) => r.level.micA, used: () => true },
    { id: "b", name: "Mic B", level: (r) => r.level.micB, used: (r) => r.seen.beamOn },
  ], stages: [
    [0, "Talk", "The mics only go on while you press Talk, or in a hands-free cell call.", (r) => talkDoor(r, r.seen.builtInOpen, r.now.headsetIn && "A headset is plugged in, so its mic is used.")],
    [1, "Mic beam", "Joins mic A and mic B into one, so that they listen in one direction, to you.", (r, l) => {
      const a = r.beam.angle;
      if (!r.seen.builtInOpen) return { s: "Waiting", look: "", n: "The mics are closed." };
      if (!r.seen.beamOn) return { s: "Off", look: "off", n: "Switched off: only mic A is used." };
      return { s: a ? `${Math.abs(a)}° ${a > 0 ? "left" : "right"}` : "Ahead", look: "on", beam: a, out: r.level.beam ?? l, n: `${r.seen.beamSteering ? "Following the talker" : "Fixed"}, pointing ${a ? `${Math.abs(a)}° to the ${a > 0 ? "left, toward mic B" : "right, toward mic A"}` : "straight ahead"}.` };
    }],
    [2, "Echo cancel", "The mics hear the speaker. This takes that out again.", (r) => ({ ...canceller(r, "speaker", r.seen.builtInOpen, "the speaker"), out: r.level.builtInClean ?? QUIET })],
    [3, "Leveller", "Brings your voice to the right loudness.", (r, l) => levelled(leveller(r.now.levellersOn, r.gain.builtInLevel, r.seen.builtInOpen && l > CARRIES), l)],
    [4, "Squeal cut", "Finds a squeal (a single steady tone) and cuts it out. Also turns the mic down when it only hears our own sound from a radio in the room.", (r) => ({ ...micSqueal(r, !r.now.headsetIn && r.now.micOpen, !r.now.headsetIn && r.now.micNotch, r.notchHz.mic), out: r.now.headsetIn ? QUIET : r.level.micMix })],
  ] },
  { id: "radio", name: "Radio", who: "The radio", there: (r) => r.now.radioIn, level: (r) => r.level.radioRaw, state: (r) => (r.seen.radioKeyed ? "Keyed" : ""), stages: [
    [0, "Bass cut", "Takes hum out of the radio's sound.", (r) => ({ ...bassCut(r.now.radioBassCut), out: r.level.radioCut ?? QUIET })],
    [2, "Gate", "Keeps the radio's hiss out. It opens when someone talks on the radio.", (r) => {
      if (r.seen.radioReceiving) return { s: "Open", look: "on", door: true, n: "Someone is talking on the radio." };
      if (r.seen.radioTones) return { s: "Tones only", look: "warn", door: true, n: "We're sending on the radio. What it says meanwhile goes to the speaker and headset only." };
      return { s: "Shut", look: "", door: false, shut: true, out: QUIET, n: r.seen.radioKeyed ? "We're sending on the radio, so it can't receive." : `Opens above ${lvl(r.level.radioThreshold)}. The radio is at ${lvl(r.level.radioCut)}.` };
    }],
    [3, "Leveller", "Brings every radio to the same loudness.", (r, l) => {
      const o = leveller(r.now.levellersOn, r.seen.radioTones && !r.seen.radioReceiving ? r.gain.keyedLevel : r.gain.radioLevel, r.seen.radioReceiving || r.seen.radioTones);
      return { ...o, out: l <= -90 ? QUIET : r.level.radioMix ?? QUIET };
    }],
  ] },
  { id: "phone", name: "Cell phone", who: "The cell phone", there: (r) => r.now.call, away: "No call", level: (r) => r.level.phoneIn, state: () => "In a call", stages: [
    [0, "Call", "The phone only joins in during a call.", (r) => ({ s: r.now.call ? "In a call" : "Shut", look: r.now.call ? "on" : "", door: r.now.call, shut: !r.now.call, n: r.now.call ? "The phone's sound goes on just as it comes in." : "No call." })],
  ] },
  { id: "own", name: "Bridge's voice", who: "The Bridge", inside: true, there: () => true, level: (r) => (r.seen.ringIn || r.seen.ringOut ? Math.max(r.level.speakerOut ?? QUIET, r.level.headsetOut ?? QUIET) : r.seen.prompt ? r.level.promptMix : QUIET), state: (r) => (r.seen.ringIn || r.seen.ringOut ? "Ring sound" : r.seen.prompt ? "Speaking" : r.seen.testTone ? "Test tone" : "Nothing to say"), stages: [] },
];
const OUTPUTS = [
  { id: "cave", name: "Cave line", to: "cave line", there: () => true, level: (r) => r.level.caveOut, state: (r) => (r.seen.ringOut ? "Ringing out" : r.seen.dataOut ? "Sending data" : ""), stages: [
    [1, "Leveller", "Brings what we send to the loudness the line needs.", (r, l) => levelled(leveller(r.now.caveSendLevel, r.gain.caveSendLevel, l > CARRIES), l)],
    [2, "Voice filter", "Keeps only the part of the sound a phone line carries.", voiceBand],
    [3, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => ({ ...limiter(r.seen.limitCave, r.gain.limitCave, "the limit"), out: r.level.caveOut ?? QUIET })],
  ] },
  { id: "headset", name: "Headset", to: "headset", there: (r) => r.now.headsetIn, level: (r) => r.level.headsetOut, state: () => "", stages: [
    [1, "Volume", "The headset volume from the buttons.", (r, l) => ({ s: r.gain.headset == null ? "Waiting" : db(r.gain.headset), look: r.gain.headset == null ? "" : "on", gain: r.gain.headset, out: l + (r.gain.headset ?? 0), shut: r.gain.headset != null && r.gain.headset <= -60, n: "Set with the volume buttons." })],
    [2, "Bass cut", "Takes out the bass, for tests.", (r) => bassCut(r.now.headsetBassCut)],
    [3, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => limiter(r.seen.limitHeadset, r.gain.limitHeadset, "the limit")],
    [4, "Sidetone", "Adds your own voice to the earpiece, so you hear yourself talk.", (r) => ({ s: r.seen.sidetone ? `You ${db(r.gain.sidetone ?? 0)}` : "Waiting", look: r.seen.sidetone ? "on" : "", gain: r.seen.sidetone ? r.gain.sidetone : null, out: r.level.headsetOut ?? QUIET, n: r.seen.sidetone ? "Your own voice is in the earpiece." : "Comes on while the headset mic is open." })],
  ] },
  { id: "speaker", name: "Speaker", to: "speaker", there: () => true, level: (r) => r.level.speakerOut, state: () => "", stages: [
    [0, "Same room", "If the caller stands near us, the two units would squeal. This turns only the cave line down and shifts its pitch a little.", (r) => ({ s: r.now.roomSame ? `Cave −${size(r.gain.roomDuck ?? 0)}` : r.seen.roomListening ? "Comparing" : "Not needed", look: r.now.roomSame ? "warn" : "", gain: r.now.roomSame ? r.gain.roomDuck : null, n: r.now.roomSame ? "The caller is near us, so the cave line is turned down here." : r.seen.roomListening ? "Comparing the caller's voice with what our mic hears." : "The caller isn't near us." })],
    [1, "Volume", "The speaker volume from the buttons, plus a fixed boost. It mutes while you talk on the built-in mics, so it can't squeal.", (r, l) => {
      const special = r.seen.prompt ? "Prompt only" : r.seen.radioTones ? "Tones only" : "";
      const zero = r.gain.speaker <= -63;
      if (r.now.speakerMuted) return { s: r.seen.radioTones && !r.seen.prompt && zero ? "Muted" : special || "Muted", look: "warn", door: !!special, shut: !special, out: special ? r.level.speakerOut : QUIET, n: "Muted while you talk on the built-in mics." };
      if (zero) return { s: r.seen.prompt ? "Prompt only" : "Volume at 0", look: "off", door: r.seen.prompt, shut: !r.seen.prompt, out: r.seen.prompt ? r.level.speakerOut : QUIET, n: "The volume is all the way down. Voice prompts still play." };
      return { s: db(r.gain.speaker ?? 0), look: "on", gain: r.gain.speaker, out: l + (r.gain.speaker ?? 0), n: "Set with the volume buttons, with the speaker's fixed boost." };
    }],
    [2, "Bass cut", "Takes out the bass, for tests.", (r) => bassCut(r.now.speakerBassCut)],
    [3, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => ({ ...limiter(r.seen.limitSpeaker, r.gain.limitSpeaker, "the limit"), out: r.level.speakerOut ?? QUIET })],
  ] },
  { id: "radio", name: "Radio", to: "radio", there: (r) => r.now.radioIn, level: (r) => r.level.radioOut, state: (r) => (r.now.radioBreak ? "Resting" : r.seen.radioKeyed ? "Keyed" : ""), stages: [
    [0, "Send gate", "Opens when there's something to send, and keys the radio.", (r) => ({ s: r.now.radioBreak ? "Resting" : r.seen.radioSending ? "Open" : "Shut", look: r.now.radioBreak ? "bad" : r.seen.radioSending ? "on" : "", door: r.seen.radioSending, shut: !r.seen.radioSending, out: r.seen.radioSending ? r.level.radioSum ?? QUIET : QUIET, n: r.now.radioBreak ? "It sent for 60 s, so it rests for 5 s." : r.seen.radioSending ? "There's something to send." : r.seen.radioReceiving ? "Someone is talking on the radio, so we wait." : "Nothing to send." })],
    [1, "Leveller", "Brings what we send to the loudness the radio needs.", (r, l) => levelled(leveller(r.now.radioSendLevel, r.gain.radioSendLevel, l > CARRIES), l)],
    [2, "Voice filter", "Keeps only the part of the sound a radio carries.", voiceBand],
    [3, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => limiter(r.seen.limitRadio, r.gain.limitRadio, "the limit")],
    [4, "Wait 0.5 s", "Holds the sound back for half a second, so the radio is on the air before the first word.", (r) => ({ s: r.seen.radioKeyed ? "Radio keyed" : "Not keyed", look: r.seen.radioKeyed ? "on" : "", open: r.seen.radioKeyed, shut: !r.seen.radioKeyed, out: r.level.radioOut ?? QUIET, n: r.seen.radioKeyed ? (r.seen.radioSending ? "The radio is keyed." : "Still sending the last half second.") : "The radio isn't keyed." })],
  ] },
  { id: "phone", name: "Cell phone", to: "cell phone", there: (r) => r.now.call, away: "No call", level: (r) => r.level.phoneOut, state: () => "In a call", stages: [
    [3, "Limiter", "Catches peaks, so nothing goes out distorted.", (r) => ({ ...limiter(r.seen.limitPhone, r.gain.limitPhone, "the limit"), out: r.level.phoneOut ?? QUIET })],
  ] },
];
// Everyone hears everyone except themselves (but for the sidetone, which has its own wire).
const SELF = { cave: "cave", headset: "headset", mics: "none", radio: "radio", phone: "phone", own: "none" };
const MICS = ["headset", "mics"], EARS = ["headset", "speaker"];
const EDGES = INPUTS.flatMap((i) => OUTPUTS.filter((o) => SELF[i.id] !== o.id && !(MICS.includes(i.id) && EARS.includes(o.id))).map((o) => ({ from: i.id, to: o.id, id: `${i.id}-${o.id}` })));
// Cases where a voice that is open doesn't go to every output.
const passes = (r, e) => !(EARS.includes(e.to) ? false : e.from === "own" ? r.seen.promptLocal || r.seen.ringIn || r.seen.ringOut : e.from === "radio" && !r.seen.radioReceiving);
// Our own sound coming back: output row -> the canceller in the same input row.
const ECHOES = [["line", 0, 0], ["headset", 1, 2], ["speaker", 2, 2]];

// ---------------------------------------------------------------- the drawing
const W = 1600, TOP = 46, ROW = 98, BOX = { w: 100, h: 74 }, PORT = 136, PITCH = 108;
const H = TOP + ROW * 6 + 4;
const IN0 = PORT + 14, INEND = IN0 + 4 * PITCH + BOX.w, OUT0 = W - INEND;
const midY = (row) => TOP + ROW * row + ROW / 2;
const inX = (col) => IN0 + col * PITCH, outX = (col) => OUT0 + col * PITCH;

// A pair of mics: half-height ports, and a Talk box moved left to leave room for the wires to join.
const HALF = { w: 104, h: 35, y: 19.5 }, TALK2 = IN0 - 32;

let nodes = null, picked = null;
const boxes = new Map(); // "in-cave-0" -> { el, stage, row, last: what it showed }
function wire(id, d, voice) {
  return `<g class="fw" id="fw-${id}" ${voice ? `data-v="${voice}"` : ""}><path class="base" d="${d}"/><path class="flow" d="${d}"/></g>`;
}
function box(side, row, lane, k) {
  const [col, name] = lane.stages[k], x = side === "in" ? (lane.pair && !k ? TALK2 : inX(col)) : outX(col), y = midY(row) - BOX.h / 2;
  return `<g class="fbox" id="fb-${side}-${lane.id}-${k}" data-k="${side}-${lane.id}-${k}" tabindex="0" role="button" transform="translate(${x} ${y})"><rect width="${BOX.w}" height="${BOX.h}" rx="9"/><text class="nm" x="50" y="21">${esc(name)}</text><text class="st" x="50" y="41"></text><g class="art" transform="translate(50 58)"></g></g>`;
}
function port(side, row, lane) {
  const x = side === "in" ? (lane.inside ? PORT / 2 + 16 : 0) : W - PORT, y = midY(row) - BOX.h / 2;
  return `<g class="fport" id="fp-${side}-${lane.id}" ${side === "in" ? `data-v="${lane.id}"` : ""} transform="translate(${x} ${y})"><rect class="bg" width="${PORT}" height="${BOX.h}" rx="9"/><rect class="tag" x="0" y="10" width="5" height="${BOX.h - 20}" rx="2.5"/><text class="nm" x="16" y="22">${esc(lane.name)}</text><text class="st" x="16" y="41"></text><rect class="trk" x="16" y="53" width="${PORT - 30}" height="8" rx="3"/><rect class="bar" x="16" y="53" width="0" height="8" rx="3"/></g>`;
}
function halfPort(row, lane, mic, i) {
  return `<g class="fport half" id="fp-in-${lane.id}-${mic.id}" data-v="${lane.id}" transform="translate(0 ${midY(row) + (i ? HALF.y : -HALF.y) - HALF.h / 2})"><rect class="bg" width="${HALF.w}" height="${HALF.h}" rx="8"/><rect class="tag" x="0" y="7" width="5" height="${HALF.h - 14}" rx="2.5"/><text class="nm" x="12" y="17">${esc(mic.name)}</text><text class="st" x="${HALF.w - 6}" y="17" text-anchor="end"></text><rect class="trk" x="12" y="24" width="${HALF.w - 20}" height="5" rx="2"/><rect class="bar" style="height:5px" x="12" y="24" width="0" height="5" rx="2"/></g>`;
}
const curve = (a, b) => {
  const x0 = INEND, x1 = OUT0, m = (x0 + x1) / 2;
  return `M${x0} ${midY(a)}C${m} ${midY(a)} ${m} ${midY(b)} ${x1} ${midY(b)}`;
};
function build() {
  if (nodes) return;
  let s = `<rect class="body" x="${PORT / 2}" y="6" width="${W - PORT}" height="${H - 12}" rx="26"/>`;
  s += [["Comes in", 0, "start"], ["Cleaned up and levelled", (IN0 + INEND) / 2, "middle"], ["Who hears whom", W / 2, "middle"], ["Made ready to go out", (OUT0 + W - IN0) / 2, "middle"], ["Goes out", W, "end"]].map(([t, x, a]) => `<text class="hd" x="${x}" y="32" text-anchor="${a}">${t}</text>`).join("");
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
      const y = midY(row), my = y + (i ? HALF.y : -HALF.y), x0 = TALK2 + BOX.w, x1 = inX(1), m = (x0 + x1) / 2;
      s += wire(`in-${lane.id}-${mic.id}0`, `M${HALF.w} ${my}H${TALK2}`, lane.id) + wire(`in-${lane.id}-${mic.id}1`, `M${x0} ${my}C${m} ${my} ${m} ${y} ${x1} ${y}`, lane.id);
    });
    to.forEach((x, k) => { if (x > at[k] && !(lane.pair && k < 2)) s += wire(`in-${lane.id}-${k}`, `M${at[k]} ${midY(row)}H${x}`, lane.id); });
  });
  for (const e of EDGES) s += wire(e.id, curve(INPUTS.findIndex((i) => i.id === e.from), OUTPUTS.findIndex((o) => o.id === e.to)), e.from);
  OUTPUTS.forEach((lane, row) => {
    const at = [OUT0, ...lane.stages.map(([c]) => outX(c) + BOX.w)], to = [...lane.stages.map(([c]) => outX(c)), W - PORT];
    to.forEach((x, k) => { if (x > at[k]) s += wire(`out-${lane.id}-${k}`, `M${at[k]} ${midY(row)}H${x}`, ""); });
  });
  for (const [side, lanes] of [["in", INPUTS], ["out", OUTPUTS]])
    lanes.forEach((lane, row) => (s += `<g class="flane" id="fl-${side}-${lane.id}">${lane.pair ? lane.pair.map((mic, i) => halfPort(row, lane, mic, i)).join("") : port(side, row, lane)}${lane.stages.map((_, k) => box(side, row, lane, k)).join("")}</g>`));
  // Sidetone: your own voice, from behind the echo cancel box, under the row and into the Sidetone box.
  {
    const row = 1, y = midY(row) + BOX.h / 2 + 7, x0 = inX(2) + BOX.w + 4, x1 = outX(4) + 50;
    s += wire("sidetone", `M${x0} ${midY(row)}V${y - 5}Q${x0} ${y} ${x0 + 5} ${y}H${x1 - 5}Q${x1} ${y} ${x1} ${y - 5}V${midY(row) + BOX.h / 2}`, "headset");
  }
  // The free corner: what a wire looks like when.
  const ky = midY(5), kx = OUT0 + 70;
  s += `<g class="fkey">` + [["shut", "Shut"], ["open", "Open, quiet"], ["open live", "Carrying sound"]].map(([c, t], i) => `<g class="fw ${c}" data-v="cave" transform="translate(${kx + i * 178} ${ky - 14})"><path class="base" d="M0 0H44"/><path class="flow" d="M0 0H44" stroke-width="7"/><text x="54" y="5">${t}</text></g>`).join("") +
    `<path class="fecho on" d="M${kx} ${ky + 18}h44"/><text x="${kx + 54}" y="${ky + 23}">Our own sound coming back, for the echo cancelers to take out</text></g>`;
  $("f-map").innerHTML = `<svg viewBox="-2 0 ${W + 4} ${H}" role="group" aria-label="Audio paths through the Echo Bridge">${s}</svg>`;
  nodes = new Map([...$("f-map").querySelectorAll("[id]")].map((e) => [e.id, e]));
  for (const [side, lanes] of [["in", INPUTS], ["out", OUTPUTS]])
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
  if (d.gain != null) {
    const w = Math.max(0, Math.min(38, (Math.abs(d.gain) / 30) * 38));
    return `<rect class="trk" x="-38" y="-4" width="76" height="8" rx="3"/><rect class="${d.gain > 0 ? "up" : "dn"}" x="${d.gain > 0 ? 0 : -w}" y="-4" width="${w.toFixed(1)}" height="8"/><path class="mid" d="M0 -7V7"/>`;
  }
  return "";
}
function drawBox(key, d) {
  const b = boxes.get(key);
  b.d = d;
  set(b.el, "class", `fbox ${d.look || ""}${picked === key ? " picked" : ""}`);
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
  const there = lane.there(r), open = there && !waiting && r.seen.builtInOpen;
  for (const mic of lane.pair) {
    const id = `in-${lane.id}-${mic.id}`, el = nodes.get("fp-" + id), v = there ? eased("p-" + id, mic.level(r)) : QUIET;
    text(el.children[3], there ? lvl(v).replace("FS", "") : "");
    set(el.children[5], "width", (Math.max(0, Math.min(1, (v + 70) / 70)) * (HALF.w - 20)).toFixed(1));
    set(el, "class", `fport half${there && v > CARRIES ? " live" : ""}`);
    drawWire(id + "0", there, mic.level(r));
    drawWire(id + "1", open && mic.used(r), mic.level(r));
  }
}
// Goes along a row. Returns whether it is open at the end, and how loud.
function drawLane(side, lane, r, start, waiting) {
  const there = lane.there(r);
  let open = there, level = start;
  set(nodes.get(`fl-${side}-${lane.id}`), "class", `flane${there ? "" : " away"}`);
  drawWire(`${side}-${lane.id}-0`, open, level);
  lane.stages.forEach(([, , , f], k) => {
    const d = waiting ? { s: "Waiting", look: "", n: waiting } : f(r, level ?? QUIET);
    if (d.shut || waiting) open = false;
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
  drawSummary(r, heardBy, ends);
  drawPicked();
}
function drawSummary(r, heardBy, ends) {
  const echoOnly = r.seen.echoDecides && !r.seen.caveGateOpen; // what the cave line lets through then is us
  const talking = INPUTS.filter((i) => heardBy[i.id].length && !(i.id === "cave" && echoOnly)).map((i) => `<li data-v="${i.id}"><i></i><b>${esc(i.who)}</b> → ${esc(words(heardBy[i.id]))}</li>`);
  if (!talking.length) {
    const mic = MICS.find((m) => ends[m].open);
    talking.push(`<li>${r.seen.ringOut ? "Ringing the cave line." : r.seen.ringIn ? "A ring is coming in." : r.now.selfTest ? "Playing the self-test sound." : mic ? `Your ${mic === "headset" ? "headset mic is" : "mics are"} open, but quiet.` : "Nobody is talking."}</li>`);
  }
  const h = talking.join("");
  if ($("f-now").dataset.h !== h) $("f-now").innerHTML = $("f-now").dataset.h = h;
}
function drawPicked() {
  const b = boxes.get(picked), el = $("f-info");
  const h = b ? `<b>${esc(b.lane.name)}, ${b.side === "in" ? "coming in" : "going out"}: ${esc(b.stage[1])}</b><span>${esc(b.stage[2])}</span><span class="nw">${esc(b.d?.n || "")}</span>` : `<span>Press any box to see what it's for and what it's doing.</span>`;
  if (el.dataset.h !== h) el.innerHTML = el.dataset.h = h;
}
function pick(key) {
  boxes.get(picked)?.el.classList.remove("picked");
  picked = picked === key ? null : key;
  boxes.get(picked)?.el.classList.add("picked");
  drawPicked();
}

// ---------------------------------------------------------------- reports
let last = null, lastAt = 0, held = false;
const visible = () => !$("p-paths").hidden;
// One report from the unit (or the sample).
export function takePaths(r) {
  last = r;
  lastAt = Date.now();
  $("f-body").hidden = false;
  if (!held && visible()) draw(r);
  status();
}
export function clearPaths() {
  last = null;
  shown.clear();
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
export function initPaths() {
  $("f-hold").addEventListener("click", () => hold(!held));
  const boxOf = (e) => e.target.closest(".fbox")?.dataset.k;
  $("f-map").addEventListener("click", (e) => boxOf(e) && pick(boxOf(e)));
  $("f-map").addEventListener("keydown", (e) => {
    if ((e.key !== "Enter" && e.key !== " ") || !boxOf(e)) return;
    e.preventDefault();
    pick(boxOf(e));
  });
  setInterval(() => visible() && status(), 500);
}
