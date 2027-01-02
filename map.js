// The map on the Cave Network tab (Sam, 2026-12-28): the cave line as a picture. The unit on the cable, a
// line, and an icon for every other unit heard, lit up while it talks or rings.
// Evenly spaced, in the order they were heard, until the units can measure
// distances. The words and figures come from monitor.js (mapState()).
//
// A unit that talks says so on the line (MSG_AUDIO: at the start, every 2 s, at
// the end). A legacy phone sends no data, so it's only known by its voice: speech
// on the line while no unit says it's talking, or a ring no unit announced (Sam,
// 2026-12-31: "someone" and a legacy phone are the same thing). That can't tell one from two, so
// there's one icon for all of them. An Echo Phone V1 with firmware before 1.1.2 is one of them.

import { deviceIcon } from "./icons.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const KIND = { EchoBridgeV2: "Echo Bridge V2", EchoPhoneV2: "Echo Phone V2", EchoPhoneV1: "Echo Phone V1" };

// ---------------------------------------------------------------- the phone without data
const ONSET_MS = 700;   // a unit's own message comes within ~0.5 s of its talk; after this it's a legacy phone
const HOLD_MS = 500;    // the unit's "cave voice" stays on this long after the voice
const SHORT_MS = 400;   // shorter sounds aren't speech
const GAP_MS = 700;     // silence that ends a stretch of speech
const RING_MS = 2000;   // the end of a ring isn't speech
const RANG_LATE_MS = 5000; // a unit's "rang, it's over" comes within this
let spell = null;       // { from, last, unit, was }: speech on the line now
let over = null;        // the one before, while nobody has said it was theirs
let legacyAt = 0;       // when it was last heard, 0 = never
let legacyOn = false, voiceOn = false, ringAt = 0;
let ringing = null;     // { from, last, was, wasRang }: the ring no unit announced, on the line now or just over
let legacyRing = false, legacyRang = 0;

// With every status of the unit on the cable: r is its record, others the units heard.
export function mapVoice(r, others, now = Date.now()) {
  if (r.ring) ringAt = now;
  legacyRing = r.ring === "in" && !others.some((u) => u.ring);
  if (legacyRing) {
    if (!ringing || now - ringing.last > RING_MS) ringing = { from: now, last: now, was: legacyAt, wasRang: legacyRang };
    ringing.last = legacyAt = legacyRang = now;
  } else if (ringing && others.some((u) => u.rangAt >= ringing.from)) {
    // A unit says it was the one: its message before the ring got lost.
    if (legacyAt === ringing.last) legacyAt = ringing.was;
    legacyRang = ringing.wasRang;
    ringing = null;
  } else if (ringing && now - ringing.last > RANG_LATE_MS) ringing = null;
  voiceOn = !!r.talk?.cave && now - ringAt > RING_MS;
  const unit = others.some((u) => u.sending);
  if (spell && now - spell.last > GAP_MS) {
    // Too short for ONSET_MS, but speech all the same ("OK").
    if (!spell.unit && spell.last - spell.from > HOLD_MS + SHORT_MS) legacyAt = spell.last;
    over = spell.unit ? null : spell;
    spell = null;
  }
  if (voiceOn) {
    // A unit stopped and the speech goes on: it's a legacy phone, no need to wait again.
    const goesOn = spell?.unit && !unit && now - spell.unit > GAP_MS + HOLD_MS;
    if (!spell || goesOn) spell = { from: goesOn ? now - ONSET_MS : now, last: now, unit: 0, was: legacyAt };
    spell.last = now;
  }
  if (spell && unit) {
    if (!spell.unit) legacyAt = spell.was; // it was this unit all along, its first message got lost
    spell.unit = now;
  }
  legacyOn = voiceOn && !spell.unit && now - spell.from >= ONSET_MS;
  if (legacyOn) legacyAt = now;
}
// An Echo Phone V1 is done talking: if "I'm talking" got lost (or its firmware doesn't send that yet),
// the speech until now was its, not a legacy phone's.
export function thatWasMe(now = Date.now()) {
  if (spell && !spell.unit) (legacyAt = spell.was), (spell.unit = now);
  else if (over && now - over.last < 3000) legacyAt = over.was;
  over = null;
  legacyOn = false;
}
// For the sample data: a legacy phone that was heard a while ago (Sam, 2026-12-31).
export const heardLegacy = (msAgo) => (legacyAt = Date.now() - msAgo);
export function clearMap() {
  spell = null;
  ringing = null;
  legacyAt = ringAt = legacyRang = 0;
  legacyOn = legacyRing = voiceOn = false;
  shape = $("g-line").innerHTML = "";
  put($("g-say"), "Waiting for the unit…");
}

// ---------------------------------------------------------------- drawing
function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
}
const RANG_MS = 60000; // who rang stays readable for a minute
// What a unit is doing: [words, look]. "talk" and "ring" send something down the line.
function doing(u, now) {
  if (u.dev === "legacy") {
    if (legacyRing) return ["Ringing", "ring"];
    if (legacyOn) return ["Talking", "talk"];
    return now - legacyRang < RANG_MS ? [`Rang ${ago(now - legacyRang)} ago`, ""] : [`Heard ${ago(now - legacyAt)} ago`, ""];
  }
  if (u.asleep) return ["Asleep", "gone"];
  if (u.ring === "out") return ["Ringing", "ring"];
  if (u.talk.ptt) return [u.talk.hs ? "Talking on the headset" : "Talking", "talk"];
  if (u.talk.radio) return ["Radio is talking", "talk"];
  if (u.talk.call) return u.talk.caller ? ["Cell phone is talking", "talk"] : ["On a cell call", ""];
  if (u.local) return ["Not talking", ""];
  if (now - (u.rangAt || 0) < RANG_MS) return [`Rang ${ago(now - u.rangAt)} ago`, ""];
  if (now - (u.talkedAt || 0) < RANG_MS) return [`Talked ${ago(now - u.talkedAt)} ago`, ""];
  return u.late ? [`Not heard for ${ago(now - u.at)}`, "gone"] : [`Heard ${ago(now - u.at)} ago`, ""];
}
const PORTS = [["radio", "radio"], ["phone", "cell phone"], ["hs", "headset"]];
function facts(u) {
  if (u.dev === "legacy") return `<small>Known only by its voice or ring. It may be more than one, or an Echo Phone V1 with firmware older than 1.1.2.</small>`;
  const plugged = PORTS.filter(([k]) => u.plug?.[k]).map(([, name]) => name).join(", ");
  const b = u.batt;
  return (b ? `<span class="gbat${b.pct <= 10 ? " crit" : b.pct <= 20 ? " low" : ""}"><i><u style="width:${b.pct}%"></u></i>${b.pct} %${b.charging ? ", charging" : ""}</span>` : "") +
    (plugged ? `<small>${esc(plugged[0].toUpperCase() + plugged.slice(1))} plugged in</small>` : "");
}

const who = (u) => (u.dev === "legacy" ? "a legacy phone" : u.name || `${KIND[u.dev] || ""} ${u.id}`.trim());
let shape = "";
const put = (el, h) => el._h !== h && (el.innerHTML = el._h = h);
const look = (el, c) => el.className !== c && (el.className = c); // 4 times a second: only what changed

// s: { units, line, watching }, units[0] = the one on the cable.
export function drawMap(s) {
  if ($("p-network").hidden) return;
  const box = $("g-line"), now = Date.now(), here = s.units[0];
  if (!here) return;
  const units = legacyAt ? [...s.units, { id: "legacy", dev: "legacy", talk: {} }] : s.units;
  const alone = units.length === 1;
  const down = box.clientWidth < units.length * 156 + (units.length - 1) * 28;
  const next = units.map((u) => `${u.id}/${u.dev}`).join() + down;
  // The parts stay while their number and order do, or the moving dots would start over.
  if (next !== shape) {
    shape = next;
    box.className = down ? "gmap down" : "gmap";
    box.innerHTML = units.map((u, i) => `${i ? `<div class="gseg" aria-hidden="true"></div>` : ""}<div class="gnode" role="listitem"><div class="gicon">${deviceIcon(u.dev)}</div><div class="gtext"><b></b><small></small><span class="gdo"></span><div class="gfacts"></div></div></div>`).join("") +
      (alone ? `<div class="gseg open" aria-hidden="true"></div>` : "");
  }
  const nodes = box.querySelectorAll(".gnode"), segs = box.querySelectorAll(".gseg");
  const states = units.map((u) => doing(u, now));
  units.forEach((u, i) => {
    const [words, how] = states[i], n = nodes[i], name = u.dev === "legacy" ? "Legacy phone" : u.name || KIND[u.dev] || u.id;
    look(n, `gnode ${how}`);
    put(n.querySelector("b"), esc(name));
    put(n.querySelector("small"), u.dev === "legacy" ? "sends no data" : [u.name && KIND[u.dev], !(u.name && u.local) && u.id, u.local && "this device"].filter(Boolean).map((x) => `<span style="white-space:nowrap">${esc(x)}</span>`).join(" · "));
    put(n.querySelector(".gdo"), esc(words));
    put(n.querySelector(".gfacts"), facts(u));
  });
  // Away from whoever sends.
  const from = states.flatMap(([, how], i) => (how === "talk" || how === "ring" ? [i] : []));
  segs.forEach((el, i) => look(el, ["gseg", alone && "open", s.line === "shorted" && "short", from.some((k) => k <= i) && "fwd", from.some((k) => k > i) && "back"].filter(Boolean).join(" ")));

  // Down the page the text sets how far apart the icons are, so the line is laid between them.
  if (down) {
    const mid = [...nodes].map((n) => n.offsetTop + n.offsetHeight / 2);
    segs.forEach((el, i) => ((el.style.top = `${mid[i]}px`), (el.style.height = `${(mid[i + 1] ?? mid[i] + 110) - mid[i]}px`)));
  }

  const talkers = units.filter((_, i) => states[i][1] === "talk").map((u) => who(u));
  const ringer = units.find((_, i) => i && states[i][1] === "ring");
  const say = here.asleep ? "This device is asleep, so it doesn't hear the others."
    : ringer ? `${who(ringer)} is ringing.`
    : here.ring === "out" ? "This device is ringing the line."
    : talkers.length ? `${talkers.join(" and ")} ${talkers.length > 1 ? "are" : "is"} talking.`
    : s.line === "shorted" ? "The line is shorted."
    : alone ? (s.line === "phones" ? "Something is on the line, but nobody has been heard yet." : "Nobody else heard yet.")
    : "Nobody is talking.";
  put($("g-say"), esc(say[0].toUpperCase() + say.slice(1)));
  look($("g-say"), s.line === "shorted" && !talkers.length ? "gsay bad" : here.ring || talkers.length ? "gsay on" : "gsay");
}
