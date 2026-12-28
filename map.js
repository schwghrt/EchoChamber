// Map tab (Sam, 2026-12-28): the cave line as a picture. The unit on the cable, a
// line, and an icon for every other unit heard, lit up while it talks or rings.
// Evenly spaced, in the order they were heard, until the units can measure
// distances. The words and figures come from monitor.js (mapUnits()).
//
// A unit that talks says so on the line (MSG_AUDIO: at the start, every 2 s, at
// the end). A legacy phone sends no data, so it's only known by its voice: speech
// on the line while no unit says it's talking. That can't tell one from two, so
// there's one icon for all of them. Echo Phones send no data yet either.

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------------------------------------------------------------- icons
// The Bridge's front: four round icons over the speaker, a volume bar each side.
// The Echo Phone's: speaker, three upright light bars, Talk and Ring. --k is the outline.
const row = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("");
const ICON = {
  EchoBridgeV2: `<path d="M80 20V5" class="o"/><rect x="5" y="18" width="86" height="58" rx="9" class="box"/>${row(4, (i) => `<circle cx="${27 + i * 14}" cy="31" r="4.6" class="t"/>`)}${row(4, (i) => `<path d="M14 ${40 + i * 8}h3M79 ${40 + i * 8}h3" class="i"/>`)}${row(3, (r) => row(6, (c) => `<circle cx="${33 + c * 6}" cy="${48 + r * 7}" r="1.7" class="d"/>`))}`,
  EchoPhoneV2: `<rect x="18" y="5" width="60" height="72" rx="9" class="box"/>${row(4, (r) => row(4, (c) => `<circle cx="${28 + c * 6}" cy="${16 + r * 7}" r="1.7" class="d"/>`))}${row(3, (c) => row(4, (r) => `<path d="M${55 + c * 7} ${16 + r * 7}h3" class="i"/>`))}<rect x="26" y="50" width="20" height="17" rx="5" class="t"/><rect x="50" y="50" width="20" height="17" rx="5" class="t"/>`,
  legacy: `<path d="M18 38h60l7 38H11z" class="box"/><circle cx="48" cy="57" r="11" class="t"/><circle cx="48" cy="57" r="3" class="d"/><path d="M34 38v-9M62 38v-9" class="o"/><path d="M9 25c0-13 16-19 39-19s39 6 39 19c0 5-3 7-7 7h-7c-4 0-6-2-6-6 0-3-7-5-19-5s-19 2-19 5c0 4-2 6-6 6h-7c-4 0-7-2-7-7z" class="box"/>`,
};
const icon = (dev) => `<svg viewBox="0 0 96 80" aria-hidden="true">${ICON[dev] || ICON.EchoBridgeV2}</svg>`;
const KIND = { EchoBridgeV2: "Echo Bridge", EchoPhoneV2: "Echo Phone" };

// ---------------------------------------------------------------- the phone without data
const ONSET_MS = 1200;  // speech this long, and still no unit says it's talking
const HOLD_MS = 500;    // the unit's "cave voice" stays on this long after the voice
const SHORT_MS = 400;   // shorter sounds aren't speech
const GAP_MS = 700;     // silence that ends a stretch of speech
const RING_MS = 2000;   // the end of a ring isn't speech
let spell = null;       // { from, last, unit, was }: speech on the line now
let legacyAt = 0;       // when it was last heard, 0 = never
let legacyOn = false, voiceOn = false, ringAt = 0;

// With every status of the unit on the cable: r is its record, others the units heard.
export function mapVoice(r, others, now = Date.now()) {
  if (r.ring) ringAt = now;
  voiceOn = !!r.talk?.cave && now - ringAt > RING_MS;
  const unit = others.some((u) => u.sending);
  if (spell && now - spell.last > GAP_MS) {
    // Too short for ONSET_MS, but speech all the same ("OK").
    if (!spell.unit && spell.last - spell.from > HOLD_MS + SHORT_MS) legacyAt = spell.last;
    spell = null;
  }
  if (voiceOn) {
    // A unit stopped and the speech goes on: from here it's someone else.
    if (!spell || (spell.unit && !unit && now - spell.unit > GAP_MS + HOLD_MS)) spell = { from: now, last: now, unit: 0, was: legacyAt };
    spell.last = now;
  }
  if (spell && unit) {
    if (!spell.unit) legacyAt = spell.was; // it was this unit all along, its first message got lost
    spell.unit = now;
  }
  legacyOn = voiceOn && !spell.unit && now - spell.from >= ONSET_MS;
  if (legacyOn) legacyAt = now;
}
export function clearMap() {
  spell = null;
  legacyAt = ringAt = 0;
  legacyOn = voiceOn = false;
}

// ---------------------------------------------------------------- drawing
function ago(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3600)} h`;
}
// What a unit is doing: [words, look]. "talk" and "ring" send something down the line.
function doing(u, now) {
  if (u.dev === "legacy") return legacyOn ? ["Talking", "talk"] : [`Heard ${ago(now - legacyAt)} ago`, ""];
  if (u.asleep) return ["Asleep", "gone"];
  if (u.ring === "out") return ["Ringing the line", "ring"];
  if (u.ring === "in") return ["Being rung", "rung"];
  if (u.talk.ptt) return [u.talk.hs ? "Talking on the headset" : "Talking", "talk"];
  if (u.talk.radio) return ["Radio is talking", "talk"];
  if (u.talk.call) return u.talk.caller ? ["Cell phone is talking", "talk"] : ["On a cell call", ""];
  if (u.local) return ["Not talking", ""];
  return u.late ? [`Not heard for ${ago(now - u.at)}`, "gone"] : [`Heard ${ago(now - u.at)} ago`, ""];
}
const PORTS = [["radio", "radio"], ["phone", "cell phone"], ["hs", "headset"]];
function facts(u) {
  if (u.dev === "legacy") return `<small>Known only by its voice. It may be more than one, or an Echo Phone.</small>`;
  const plugged = PORTS.filter(([k]) => u.plug?.[k]).map(([, name]) => name).join(", ");
  const b = u.batt;
  return (b ? `<span class="gbat${b.pct <= 10 ? " crit" : b.pct <= 20 ? " low" : ""}"><i><u style="width:${b.pct}%"></u></i>${b.pct} %${b.charging ? ", charging" : ""}</span>` : "") +
    (plugged ? `<small>${esc(plugged[0].toUpperCase() + plugged.slice(1))} plugged in</small>` : "");
}

let shape = "";
const put = (el, h) => el._h !== h && (el.innerHTML = el._h = h);
const look = (el, c) => el.className !== c && (el.className = c); // 4 times a second: only what changed

// s: { units, line, watching }, units[0] = the one on the cable.
export function drawMap(s) {
  if ($("p-map").hidden) return;
  const box = $("g-line"), now = Date.now(), here = s.units[0];
  if (!here) return;
  const units = legacyAt ? [...s.units, { id: "legacy", dev: "legacy", talk: {} }] : s.units;
  const alone = units.length === 1;
  const down = box.clientWidth < units.length * 156 + (units.length - 1) * 40;
  const next = units.map((u) => `${u.id}/${u.dev}`).join() + down;
  // The parts stay while their number and order do, or the moving dots would start over.
  if (next !== shape) {
    shape = next;
    box.className = down ? "gmap down" : "gmap";
    box.innerHTML = units.map((u, i) => `${i ? `<div class="gseg" aria-hidden="true"></div>` : ""}<div class="gnode" role="listitem"><div class="gicon">${icon(u.dev)}</div><div class="gtext"><b></b><small></small><span class="gdo"></span><div class="gfacts"></div></div></div>`).join("") +
      (alone ? `<div class="gseg open" aria-hidden="true"></div>` : "");
  }
  const nodes = box.querySelectorAll(".gnode"), segs = box.querySelectorAll(".gseg");
  const states = units.map((u) => doing(u, now));
  units.forEach((u, i) => {
    const [words, how] = states[i], n = nodes[i], name = u.dev === "legacy" ? "Legacy phone" : u.name || KIND[u.dev] || u.id;
    look(n, `gnode ${how}`);
    put(n.querySelector("b"), esc(name));
    put(n.querySelector("small"), u.dev === "legacy" ? "sends no data" : esc([u.name && KIND[u.dev], !(u.name && u.local) && u.id, u.local && "this device"].filter(Boolean).join(" · ")));
    put(n.querySelector(".gdo"), esc(words));
    put(n.querySelector(".gfacts"), facts(u));
  });
  // Away from whoever sends. Someone rings or speaks and nobody knows who: the whole line glows.
  const from = states.flatMap(([, how], i) => (how === "talk" || how === "ring" ? [i] : []));
  const ringing = states.some(([, how]) => how === "ring" || how === "rung");
  const unknown = !from.length && (here.ring === "in" || voiceOn);
  segs.forEach((el, i) => look(el, ["gseg", alone && "open", s.line === "shorted" && "short", ringing && "ringing", from.some((k) => k <= i) && "fwd", from.some((k) => k > i) && "back", unknown && "glow"].filter(Boolean).join(" ")));

  // Down the page the text sets how far apart the icons are, so the line is laid between them.
  if (down) {
    const mid = [...nodes].map((n) => n.offsetTop + n.offsetHeight / 2);
    segs.forEach((el, i) => ((el.style.top = `${mid[i]}px`), (el.style.height = `${(mid[i + 1] ?? mid[i] + 110) - mid[i]}px`)));
  }

  const talkers = units.filter((_, i) => states[i][1] === "talk").map((u) => (u.dev === "legacy" ? "a legacy phone" : u.name || `${KIND[u.dev] || ""} ${u.id}`.trim()));
  const say = here.asleep ? "This device is asleep, so it doesn't hear the others."
    : here.ring === "in" ? "Someone is ringing."
    : here.ring === "out" ? "This device is ringing the line."
    : talkers.length ? `${talkers.join(" and ")} ${talkers.length > 1 ? "are" : "is"} talking.`
    : voiceOn ? "Someone is talking."
    : s.line === "shorted" ? "The line is shorted."
    : alone ? (s.line === "phones" ? "Something is on the line, but nobody has been heard yet." : "Nobody else heard yet.")
    : "Nobody is talking.";
  put($("g-say"), esc(say[0].toUpperCase() + say.slice(1)));
  look($("g-say"), s.line === "shorted" && !talkers.length ? "gsay bad" : here.ring ? "gsay ring" : talkers.length || voiceOn ? "gsay on" : "gsay");
}
