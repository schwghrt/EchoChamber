// Cave line tab (Sam, 2026-12-27: "Let's do the cave line"): what the Bridge knows
// about its line and how. The line check with its measurements over time, each step
// of ringing in and out, and the data messages between units. After `mon line on`
// the unit sends MSG_LINE on every change and once a second, and MSG_LINE_LOG for
// each check, ring and message (src/line/line_report.cpp, line_log.h).
//
// Watching never makes the Bridge check the line: phones on it hear the tick. Only
// the "Check now" button does.

import { MSG, encodeLine, encodeLineLog } from "./packets.js";
import { span } from "./sleep.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const db = (v, unit = " dB") => (v == null ? "–" : `${v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}${unit}`);
const many = (n, one, more = one + "s") => `${n} ${n === 1 ? one : more}`;

// ---------------------------------------------------------------- wording
const LINE = { phones: ["Phones on the line", "on"], open: ["No phones: the line is open", "warn"], shorted: ["The line is shorted", "bad"], unknown: ["Not checked yet", ""] };
const RESULT = { phones: ["Phones", "on"], open: ["Open", "warn"], shorted: ["Shorted", "bad"], noEcho: ["No answer", "warn"], disturbed: ["Not clean", ""], unknown: ["Unknown", ""] };
const WHY = {
  boot: "After the start", ringOut: "After ringing out", noAnswer: "Nobody answered after talking", disagree: "The echo canceller saw something else",
  retry: "Again: the last one found no echo", again: "Again: there was sound during the last one", routine: "Routine check", asked: "Asked for, here or by a test",
  ring: "Someone rang", voice: "Someone spoke from the cave",
};
const HOW = ["", "by a check", "by a ring", "by a voice from the cave", "by the echo canceller, for free"];
const STEPS = [["Waiting", "until it's due"], ["Telling others", "to ignore the line, 0.3 s"], ["Tick", "how much comes back?"], ["150 Hz tone", "shorted or open?"]];
const RING_STEPS = [["Message", "warns the other units"], ["Relay", "line to the ring generator"], ["28 V", "switched on"], ["Ringing", "25 Hz"], ["Back", "line to the audio again"]];
const RING_IN_STEPS = [["Announced", "waiting for the ring"], ["Pulses", "is it a ring?"], ["Ringing", "our ring sound plays"], ["Over", "our ring sound ends"]];
const RING_IN_AT = ["waiting for the ring", "is it a ring?", "ringing", "our ring sound ends"]; // as ringParts() names them
const END = {
  goingOn: "", letGo: "Ring button let go, or a set time was over", timeUp: "Stopped at the time limit", cancelled: "Cancelled before it rang", quiet: "The ringing stopped", answered: "Answered with the Talk button",
  rangOut: "Our own ring took over", neverCame: "Announced by a message, but no ring came", restart: "The unit restarted",
};
const MSGS = { status: "Status", battery: "Battery", audio: "Audio", hello: "Hello", ring: "Ring coming", mute: "Ignore the line", ping: "Who's there?", text: "Text", log: "Log" };

// ---------------------------------------------------------------- state
let rep = null, repAt = 0, power = null, sample = false, api = null, way = "all", hours = 1, hover = null;
const logs = { check: new Map(), ring: new Map(), data: new Map() };
const KEEP = { check: 1000, ring: 200, data: 1000 };
// Each measurement as it came in; a row of routine checks is one entry, so
// its earlier ones are only known as a range.
let points = []; // { at, to, echo, lo, hi, low, result, why, times }
const asleep = () => power?.state === "asleep";
const since = () => (rep ? Date.now() - repAt : 0);
// When a log entry began, ms; null = before a restart, with the clock not set then.
const begun = (e) => (e.old ? (e.at ? e.at * 1000 : null) : repAt - (rep.nowMs - e.at));
const time = (ms) => {
  if (ms == null) return "Clock not set";
  const d = new Date(ms);
  return (d.toDateString() === new Date().toDateString() ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " ") + d.toTimeString().slice(0, 8);
};
const newest = (kind) => [...logs[kind].values()].sort((a, b) => b.n - a.n);

// For the Audio paths tab: the report, and the newest message each way, in words.
export function dataNow() {
  const all = newest("data"), say = (e) => e && { good: e.way !== "broken", what: e.way === "broken" ? "Broken message" : MSGS[e.type] || e.type, id: e.id, at: begun(e), level: e.level, len: e.len };
  return { rep, asleep: asleep(), heard: say(all.find((e) => e.way !== "sent")), sent: say(all.find((e) => e.way === "sent")) };
}

// ---------------------------------------------------------------- the line check
const shown = new Map();
function html(id, h) {
  if (shown.get(id) === h) return;
  shown.set(id, h);
  $(id).innerHTML = h;
}
const steps = (list, on) => `<ol class="pst">${list.map(([name, sub], i) => `<li class="${i === on ? "on" : ""}"${i === on ? ' aria-current="step"' : ""}><b>${name}</b>${sub}</li>`).join("")}</ol>`;

function drawCheck() {
  const [name, look] = LINE[rep.line], ago = rep.sinceMs == null ? null : rep.sinceMs + since(), next = Math.max(0, rep.nextMs - since());
  html("c-state", `<span class="chip ${look}">${name}</span>${ago == null ? "" : ` <span>Confirmed ${HOW[rep.how] || ""} ${ago < 1500 ? "just now" : span(ago) + " ago"}.</span>`}`);
  html("c-steps", steps(STEPS, asleep() || !rep.step ? -1 : rep.step - 1));
  const why = (WHY[rep.nextWhy] || "").replace(/^./, (c) => c.toLowerCase());
  const waits = [rep.wait.inUse && "the line is in use", rep.wait.justSent && "it just sent something"].filter(Boolean).join(" and ");
  html("c-next", esc(
    asleep() || rep.wait.asleep ? "No checks while it's asleep. It looks again after it wakes." :
    rep.step > 1 ? "Checking now." :
    next >= 1000 ? `Next check in ${span(next)}${rep.nextWhy === "routine" ? ", if nobody uses the line until then" : `: ${why}`}.` :
    waits ? `A check is due and waits: ${waits}.` : "A check is due now."));
}
// Where the last figures sit against the limits they're judged by.
function scale(id, value, limit, below, above, from, to) {
  const x = (v) => Math.max(0, Math.min(100, (100 * (v - from)) / (to - from)));
  html(id, `<div class="cscale" role="img" aria-label="${value == null ? "Not measured" : db(value)}, limit ${db(limit)}"><i style="width:${x(limit)}%"></i><u style="left:${x(limit)}%"></u>${value == null ? "" : `<b style="left:${x(value)}%"></b>`}</div>` +
    `<div class="cends"><span>◂ ${below}</span><span>limit ${db(limit)}</span><span>${above} ▸</span></div>`);
}
function drawFigures() {
  const last = newest("check").find((e) => e.echo != null), low = rep.line === "phones" ? null : rep.low;
  $("c-echo").textContent = db(rep.echo);
  $("c-echon").textContent = "of a tick comes back. Phones on the line soak it up, so less comes back.";
  scale("c-echos", rep.echo, rep.threshold, "phones", "none", -45, -12);
  $("c-low").textContent = low == null ? "–" : db(low);
  $("c-lown").textContent = low == null ? "Only measured when no phones answer." : "of a 150 Hz tone comes back. A short swallows it.";
  scale("c-lows", low, rep.shortBelow, "shorted", "open", -48, -12);
  html("c-can", rep.delayMs == null ? "The line's echo canceller is off: no check has found the echo yet." :
    `The checks also place the line's echo canceller: our own sound comes back after <b>${(last?.delayMs ?? rep.delayMs).toFixed(1)} ms</b>${rep.removed == null ? "." : `. When it last worked it took off <b>${rep.removed.toFixed(0)} dB</b>${rep.seesEcho == null ? "" : ` and saw an echo of <b>${db(rep.seesEcho)}</b>`}.`}`);
}

// ---------------------------------------------------------------- the chart
// Two graphs over the same time: the tick, and under it the 150 Hz tone that tells
// a short from an open line (Sam, 2026-12-28: "I want to see both").
const L = 58, R = 12, TITLE = 26, PLOT = 170, GAP = 22, AXIS = 30, H = 2 * (TITLE + PLOT) + GAP + AXIS;
const DOT = { phones: "#6cc3b5", open: "#d79a5b", shorted: "#ff7a6b" };
let geo = null;
const timed = () => points.filter((p) => p.at != null).sort((a, b) => a.at - b.at);
// The last hour unless asked for more: the Bridge also sends the checks it had saved,
// and one from 8 hours ago squeezed all the new ones into the right edge (Sam, 2026-12-27).
function drawChart() {
  const every = timed(), now = Date.now(), begin = hours ? now - hours * 3600000 : -Infinity;
  const list = every.filter((p) => p.to >= begin), box = $("c-chart");
  $("c-chartbox").hidden = !every.length;
  box.hidden = !list.length;
  const before = every.length - list.length;
  html("c-chartnote", list.length ? "" : `No check in the last ${hours === 1 ? "hour" : `${hours} hours`}. ${before === 1 ? "There's one older check" : `There are ${before} older ones`}; press All to see ${before === 1 ? "it" : "them"}.`);
  if (!list.length) return void (geo = null);
  const W = Math.max(300, box.clientWidth || 700);
  const from = Math.min(Math.max(list[0].at, begin), now - 60000), x = (t) => L + ((W - L - R) * (t - from)) / (now - from);
  const S = [];
  // One graph: its values, and the limit with what's on either side of it.
  const plot = (top, title, limit, above, below, values) => {
    const all = [...values, limit], lo = Math.floor((Math.min(...all) - 2) / 5) * 5, hi = Math.ceil((Math.max(...all) + 2) / 5) * 5;
    const T = top + TITLE, y = (v) => T + (PLOT * (hi - v)) / (hi - lo), ty = y(limit), step = hi - lo > 30 ? 10 : 5;
    S.push(`<text x="0" y="${top + 12}" class="ct">${title}</text>`);
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) S.push(`<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#2a3136"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${v < 0 ? "−" + -v : v}${v + step > hi ? " dB" : ""}</text>`);
    S.push(`<line x1="${L}" x2="${W - R}" y1="${ty}" y2="${ty}" stroke="#e8e2d6" stroke-dasharray="5 4"/><text x="${W - R}" y="${ty - 6}" text-anchor="end">${above}</text><text x="${W - R}" y="${ty + 16}" text-anchor="end">${below}</text>`);
    return y;
  };
  const dot = (p, v, y, from, to) => {
    const a = Math.max(L, x(p.at)), b = x(p.to), c = DOT[p.result] || "#9aa39f";
    if (b - a > 1 || to > from) S.push(`<rect x="${a.toFixed(1)}" y="${(y(to) - 2).toFixed(1)}" width="${Math.max(2, b - a).toFixed(1)}" height="${(y(from) - y(to) + 4).toFixed(1)}" rx="2" fill="${c}" opacity=".45"/>`);
    S.push(`<circle cx="${b.toFixed(1)}" cy="${y(v).toFixed(1)}" r="4" fill="${c}" stroke="#14181b" stroke-width="1.5"/>`);
  };
  const toned = list.filter((p) => p.low != null), second = TITLE + PLOT + GAP;
  const y = plot(0, "Tick", rep.threshold, "no phones", "phones", list.flatMap((p) => [p.lo, p.hi]));
  for (const p of list) dot(p, p.echo, y, p.lo, p.hi);
  const yLow = plot(second, "150 Hz tone, when no phones answer", rep.shortBelow, "open", "shorted", toned.length ? toned.map((p) => p.low) : [-20, -45]);
  for (const p of toned) dot(p, p.low, yLow, p.low, p.low); // a row only keeps its last tone
  if (!toned.length) S.push(`<text x="${L + 10}" y="${second + TITLE + 20}">No tone here: phones answered every tick.</text>`);
  const total = now - from, unit = [15, 30, 60, 120, 300, 900, 1800, 3600, 7200, 14400, 28800, 86400].map((s) => s * 1000).find((u) => total / u <= Math.max(2, W / 120)) || 86400000;
  for (let k = 0; k * unit <= total; k++) {
    const px = x(now - k * unit), t = k * unit;
    if (px > L + 20) S.push(`<text x="${px}" y="${H - 8}" text-anchor="${k ? "middle" : "end"}">${!k ? "now" : `−${t < 60000 ? t / 1000 + " s" : t < 7200000 ? t / 60000 + " min" : Number((t / 3600000).toFixed(1)) + " h"}`}</text>`);
  }
  for (const id of ["c-ring", "c-ring2"]) S.push(`<circle id="${id}" r="8" fill="none" stroke="#e8e2d6" stroke-width="2" visibility="hidden"/>`);
  let svg = box.querySelector("svg");
  if (!svg) {
    box.innerHTML = `<svg tabindex="0" role="img"></svg><div id="c-tip" class="ctip" hidden></div>`;
    svg = box.querySelector("svg");
  }
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("aria-label", `How much of each tick and of each 150 Hz tone came back, over ${span(total)}. The list below has the figures. Arrow keys step through it.`);
  svg.innerHTML = S.join("");
  geo = { list, W, x, y, yLow };
  drawTip();
}
function drawTip() {
  const tip = $("c-tip"), ring = $("c-ring"), ring2 = $("c-ring2");
  if (!tip || !ring) return;
  const p = geo && hover != null ? geo.list[Math.min(hover, geo.list.length - 1)] : null;
  tip.hidden = !p;
  ring.setAttribute("visibility", p ? "visible" : "hidden");
  ring2.setAttribute("visibility", p?.low != null ? "visible" : "hidden");
  if (!p) return;
  const px = geo.x(p.to), w = $("c-chart").clientWidth, left = (px * w) / geo.W;
  ring.setAttribute("cx", px), ring.setAttribute("cy", geo.y(p.echo));
  if (p.low != null) ring2.setAttribute("cx", px), ring2.setAttribute("cy", geo.yLow(p.low));
  tip.innerHTML = `<b>${RESULT[p.result][0]}</b><div>Tick ${db(p.echo)}</div>${p.low == null ? "" : `<div>150 Hz tone ${db(p.low)}</div>`}<div>${esc(WHY[p.why] || "")}</div><div>${time(p.to)}${p.times > 1 ? `, the last of ${p.times}` : ""}</div>`;
  tip.style.left = left > w / 2 ? "auto" : `${left + 14}px`;
  tip.style.right = left > w / 2 ? `${w - left + 14}px` : "auto";
}

function drawChecks() {
  const list = newest("check");
  html("c-checks", list.slice(0, 200).map((e, i, all) => {
    const at = begun(e), [res, look] = RESULT[e.result], row = e.times > 1;
    const det = [e.echo != null && `Tick ${db(e.echo)}${e.hi - e.lo >= 0.1 ? ` (${db(e.lo, "")} to ${db(e.hi, "")})` : ""}`, e.low != null && `150 Hz ${db(e.low)}`, e.delayMs != null && `echo after ${e.delayMs.toFixed(1)} ms`].filter(Boolean).join(", ");
    return `${cut(all, i)}<li><time>${time(at)}</time><div><b>${esc(row ? `${e.times} routine checks in ${span(e.ms)}, all the same` : WHY[e.why] || e.why)}</b>${det ? `<small>${det}</small>` : ""}</div><span class="chip ${look}">${res}</span></li>`;
  }).join("") || `<li class="empty">No check yet.</li>`);
}
const cut = (all, i) => (all[i].old && i && !all[i - 1].old ? `<li class="cut">The unit restarted. Saved from before that:</li>` : "");

// ---------------------------------------------------------------- ringing
const ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} s` : `${v} ms`);
function ringParts(e) {
  const t = [...e.t], parts = [];
  // While it still rings, the last pulse is only the last one so far.
  if (e.in && e.end === "goingOn" && rep.ringIn.heard) t[3] = null;
  const add = (from, to, name, look) => from != null && to != null && to >= from && parts.push({ from, to, name, look });
  const live = e.end === "goingOn" ? Math.max(0, Math.round(rep.nowMs + since() - e.at)) : null; // the step still going on
  if (e.in) {
    add(t[0], t[1] ?? t[4] ?? live, "waiting for the ring", "b1");
    add(t[1], t[2] ?? t[3] ?? live, "is it a ring?", "b3");
    add(t[2], t[3] == null ? live : Math.max(t[2], t[3]), "ringing", "b2");
    if (t[2] == null && e.test) add(0, t[4] ?? live, "test sound", "b2");
    else if (t[3] != null) add(Math.max(t[2] ?? 0, t[3]), t[4] ?? live, "our ring sound ends", "b0");
  } else {
    add(0, t[0] ?? live, "message", "b1");
    add(t[0], t[1], "relay", "b3");
    add(t[1], t[2], "28 V", "b4");
    add(t[2], t[3] ?? live, "ringing", "b2");
    add(t[3], t[4], "back", "b0");
  }
  return parts;
}
function drawRings() {
  const r = rep.ringIn;
  // Both ways at once would only confuse: the way in shows while one comes in.
  const inNow = [...logs.ring.values()].filter((e) => e.in && e.end === "goingOn").at(-1), coming = !rep.ring && (r.heard || r.expected || r.sound);
  html("c-rsteps", coming ? steps(RING_IN_STEPS, inNow ? RING_IN_AT.indexOf(ringParts(inNow).at(-1)?.name) : r.heard ? 2 : r.expected ? 0 : 3) : steps(RING_STEPS, rep.ring - 1));
  html("c-rnow", rep.ring ? "Ringing out now." : r.heard ? `<span class="chip on">A ring is coming in</span>` : r.expected ? `<span class="chip on">A ring was announced</span> Waiting for the ring itself.` : r.sound ? "The ring is over. Our ring sound plays to its end." : "Not ringing." );
  html("c-latch", r.latch ? `<span class="chip warn">Set</span> A ring set it. The unit releases it about 0.3 s after the line is quiet.` : `<span class="chip">Released</span> Ready to switch the unit on when a ring comes.`);
  const list = newest("ring");
  html("c-rings", list.slice(0, 60).map((e, i, all) => {
    const parts = ringParts(e), end = Math.max(1, ...parts.map((p) => p.to)), rang = parts.find((p) => p.name === "ringing");
    const pulses = e.in && e.pulses ? `The detector counted ${many(e.pulses, "pulse")}${e.hz ? `, ${e.hz.toFixed(0)} a second` : ""}.` : "";
    const latch = e.t[5] == null ? "" : `Wake latch released after ${ms(e.t[5])}.`;
    const title = `${e.test ? "Test ring" : e.in ? "Ring in" : "Ring out"}${rang && e.end !== "goingOn" ? `, ${ms(rang.to - rang.from)}` : ""}`;
    return `${cut(all, i)}<li><time>${time(begun(e))}</time><div><b>${title}</b> ${e.end === "goingOn" ? "" : `<span>${END[e.end]}.</span>`}` +
      `<div class="cparts" aria-hidden="true">${parts.map((p) => `<i class="${p.look}" style="left:${(100 * p.from) / end}%;width:${(100 * (p.to - p.from)) / end}%"></i>`).join("")}</div>` +
      `<small>${parts.map((p) => `<span class="cpart"><i class="${p.look}"></i>${p.name} ${ms(p.to - p.from)}</span>`).join(" ")}</small>${pulses || latch ? `<small>${pulses} ${latch}</small>` : ""}</div>` +
      `<span class="chip ${e.end === "goingOn" ? "on" : e.end === "neverCame" ? "warn" : ""}">${e.end === "goingOn" ? "Now" : e.in ? "In" : "Out"}</span></li>`;
  }).join("") || `<li class="empty">No ring yet.</li>`);
}

// ---------------------------------------------------------------- data messages
function drawData() {
  const d = rep.data, tiles = [[rep.sent, "sent"], [rep.cameBack, "of them heard back"], [rep.heard, "from other units"], [rep.broken, "broken"]];
  html("c-dsum", tiles.map(([n, label], i) => `<span class="${i === 3 && n ? "hot" : ""}"><b>${n}</b> ${label}</span>`).join(""));
  const due = [["Status", rep.statusS], ["Battery", rep.batteryS], ["Hello", rep.helloS]].map(([n, s]) => `${n} ${s - since() / 1000 > 1 ? `in ${span(s * 1000 - since())}` : "now"}`).join(", ");
  html("c-dnow", `${d.sending ? `<span class="chip on">Sending</span>` : d.busy ? `<span class="chip on">Another unit is sending</span>` : `<span class="chip">Quiet</span>`} ${db(rep.band, " dBFS")} in the data band. Above −80 it waits for its turn.` +
    `${d.muted ? ` <span class="chip warn">Ignoring the line</span> Another unit asked for a moment.` : ""}`);
  html("c-due", asleep() || !d.lineOn ? "Asleep it sends nothing. What's due goes out after it wakes." : d.auto ? `Next: ${due}.` : "The regular messages are switched off (console: modem auto).");
  const all = newest("data"), list = all.filter((e) => way === "all" || e.way === way || (way === "received" && e.way === "broken"));
  html("c-rows", list.slice(0, 300).map((e) => {
    const name = MSGS[e.type] || e.type, dir = { sent: "Sent", received: "Received", broken: "Broken" }[e.way];
    const what = e.way === "broken" ? "Started right, then got lost" : `${name}${e.arg ? `, ${ms(e.arg)}` : ""}`;
    const sig = e.level == null ? (e.way === "sent" ? "not heard back" : "") : `${e.way === "sent" ? "heard back at " : ""}${db(e.level, " dBFS")}, tones ${e.margin == null ? "?" : Math.round(e.margin)} dB apart`;
    return `<li><time>${time(begun(e))}</time><div><b>${esc(what)}</b>${e.way === "received" ? ` <span>from ${esc(e.id)}</span>` : ""}${e.way === "broken" ? "" : `<small>#${e.seq}, ${e.len} bytes${sig ? `, ${sig}` : ""}</small>`}</div><span class="chip ${e.way === "broken" ? "warn" : e.way === "received" ? "on" : ""}">${dir}</span></li>`;
  }).join("") || `<li class="empty">${all.length ? "None of these." : "No message yet."}</li>`);
}

// ---------------------------------------------------------------- in and out
function draw() {
  if (!rep || $("p-line").hidden) return;
  $("c-body").hidden = false;
  drawCheck();
  drawFigures();
  drawChart();
  drawChecks();
  drawRings();
  drawData();
}
export const drawCave = draw;
let drawSoon = 0;
function soon() { // a whole log comes in at once
  if (!drawSoon) drawSoon = setTimeout(() => ((drawSoon = 0), draw()), 60);
}
export function takeLine(r) {
  // Restarted: its times start over, and it sends its log again, as far as it had saved it.
  if (rep && r.nowMs < rep.nowMs) wipe();
  rep = r;
  repAt = Date.now();
  soon();
}
export function takeLineLog(e) {
  const map = logs[e.kind], was = map.get(e.n);
  if (e.kind === "check" && e.echo != null && rep) {
    const at = begun(e), to = at == null ? null : at + e.ms, p = { result: e.result, why: e.why, low: e.low, echo: e.echo, times: e.times };
    // Seen it grow: the new one is a point of its own. Else the row is all there is.
    if (was && e.times > was.times) points.push({ ...p, at: to, to, lo: e.echo, hi: e.echo, times: 1 });
    else if (!was) points.push({ ...p, at, to, lo: e.lo, hi: e.hi });
    if (points.length > 5000) points.shift();
  }
  map.set(e.n, e);
  if (map.size > KEEP[e.kind]) map.delete(Math.min(...map.keys()));
  soon();
}
export function takeCavePower(p) {
  const was = power?.state;
  power = p;
  if (was !== p.state) soon();
}
function wipe() {
  for (const m of Object.values(logs)) m.clear();
  points = [];
}
export function clearCave(isSample = false) {
  sample = isSample;
  wipe();
  rep = power = hover = geo = null;
  $("c-body").hidden = true;
  for (const id of ["c-msg", "c-cknote"]) $(id).textContent = "";
}
// Right after `mon on` was answered, so the unit is awake.
export async function caveLive(link) {
  const m = $("c-msg");
  try {
    await link.send("mon line on\r");
    const r = await link.waitFor(/MONITOR line.*|usage: mon.*/, 2500);
    m.textContent = "";
    if (/line on/.test(r[0]) && !/usage/.test(r[0])) return;
    m.className = "msg note";
    m.textContent = /doesn't have/.test(r[0]) ? "The Echo Phone doesn't report this yet. It works on an Echo Bridge." : "This unit's firmware doesn't report this yet. It needs a newer one. The sample data shows what it looks like.";
  } catch {
    m.className = "msg bad";
    m.textContent = "The unit didn't answer. Disconnect and connect to try again.";
  }
}
async function checkNow() {
  const link = api?.current()?.link, note = $("c-cknote");
  if (sample || !link) return;
  $("c-check").disabled = true;
  note.textContent = "";
  try {
    // Asleep, the first characters only wake it.
    if (power?.state === "asleep" || power?.state === "ready") {
      await link.send("\r\r\r\r");
      await new Promise((ok) => setTimeout(ok, power?.state === "ready" ? 5000 : 2000));
      await link.send("\r");
    }
    await link.send("cave check\r");
    await link.waitFor(/checking the line/, 3000);
  } catch {
    note.textContent = "The unit didn't answer. Try again.";
  }
  $("c-check").disabled = false;
}
function save() {
  if (!rep) return;
  const iso = (v) => (v == null ? "" : new Date(v).toISOString());
  const rows = [
    ["check", "from", "to", "why", "result", "checks", "echo_db", "lowest_db", "highest_db", "tone_150hz_db", "echo_after_ms"],
    ...newest("check").reverse().map((e) => [e.n, iso(begun(e)), begun(e) == null ? "" : iso(begun(e) + e.ms), e.why, e.result, e.times, e.echo, e.lo, e.hi, e.low, e.delayMs]), [],
    ["ring", "from", "direction", "ended", ...[0, 1, 2, 3, 4, 5].map((i) => `step${i + 1}_ms`), "pulses", "hz"],
    ...newest("ring").reverse().map((e) => [e.n, iso(begun(e)), (e.in ? "in" : "out") + (e.test ? " test" : ""), e.end, ...e.t, e.in ? e.pulses : "", e.in ? e.hz : ""]), [],
    ["message", "at", "direction", "type", "from", "seq", "bytes", "level_dbfs", "tone_margin_db", "ms_in_it"],
    ...newest("data").reverse().map((e) => (e.way === "broken" ? [e.n, iso(begun(e)), e.way] : [e.n, iso(begun(e)), e.way, e.type, e.id, e.seq, e.len, e.level, e.margin, e.arg || ""])),
  ];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([rows.map((r) => r.map((c) => c ?? "").join(",")).join("\n") + "\n"], { type: "text/csv" }));
  a.download = `echo-cave-line-${sample ? "sample-" : ""}${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export function initCave(hooks) {
  api = hooks;
  $("c-save").addEventListener("click", save);
  $("c-check").addEventListener("click", checkNow);
  for (const b of $("c-way").children) b.addEventListener("click", () => {
    way = b.dataset.way;
    for (const x of $("c-way").children) x.setAttribute("aria-pressed", String(x === b));
    draw();
  });
  for (const b of $("c-hours").children) b.addEventListener("click", () => {
    hours = +b.dataset.h, hover = null;
    for (const x of $("c-hours").children) x.setAttribute("aria-pressed", String(x === b));
    draw();
  });
  const box = $("c-chart");
  const at = (e) => {
    if (!geo) return;
    const r = box.getBoundingClientRect(), f = r.width / geo.W, px = (e.clientX - r.left) / f, py = (e.clientY - r.top) / f;
    const off = (p, y) => Math.hypot(geo.x(p.to) - px, (y - py) / 3);
    const far = (p) => Math.min(off(p, geo.y(p.echo)), p.low == null ? Infinity : off(p, geo.yLow(p.low)));
    hover = geo.list.reduce((best, p, i) => (far(p) < far(geo.list[best]) ? i : best), 0);
    drawTip();
  };
  box.addEventListener("pointermove", at);
  box.addEventListener("pointerdown", at);
  box.addEventListener("pointerleave", () => ((hover = null), drawTip()));
  box.addEventListener("focusout", () => ((hover = null), drawTip()));
  box.addEventListener("keydown", (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (!by || !geo) return;
    e.preventDefault();
    hover = Math.max(0, Math.min(geo.list.length - 1, (hover ?? (by > 0 ? -1 : geo.list.length)) + by));
    drawTip();
  });
  addEventListener("resize", draw);
  setInterval(() => rep && !$("p-line").hidden && (drawCheck(), drawRings(), drawData()), 500);
}

// ---------------------------------------------------------------- sample data
// Made up: a line that was open, then shorted for a while, then got phones; then
// it follows the Monitor's sample minute.
export function caveSample(send) {
  const T0 = 2 * 3600000, rnd = (v, j) => Math.round((v + (Math.random() - 0.5) * 2 * j) * 10) / 10;
  const log = (e) => send(MSG.LINE_LOG, encodeLineLog(e));
  let nc = 0, nr = 0, nd = 0, seq = 40, first = true, was = "", ring = null, sent = 22, back = 22, heard = 31, lastEcho = -32.1, lastCheckMs = 0;
  const check = (at, why, result, echo, low = null, more = {}) => ({ kind: "check", n: ++nc, at, ms: 0, times: 1, why, result, echo, lo: echo, hi: echo, low, delayMs: echo == null ? null : rnd(41.9, 0.1), ...more });
  const row = (at, result, n, every, echo, low) => check(at, "routine", result, echo, low, { times: n, ms: (n - 1) * every, lo: echo - 0.3, hi: echo + 0.4 });
  const m = (min) => T0 - min * 60000;
  const past = () => [
    check(m(96), "boot", "open", -24.9, -22.4), row(m(95.5), "open", 41, 30000, -24.8, -22.5), check(m(74.6), "ringOut", "open", -24.9, -22.5), row(m(74), "open", 22, 30000, -25.0, -22.6),
    check(m(62.8), "routine", "shorted", -20.4, -41.1), row(m(62.2), "shorted", 18, 30000, -20.3, -40.8), check(m(53), "asked", "open", -24.7, -22.4),
    check(m(49), "ring", "phones", null), check(m(43), "disagree", "disturbed", null), check(m(42.9), "again", "phones", -32.4), row(m(37.9), "phones", 7, 300000, -32.2, null),
  ];
  const rings = [
    { in: false, end: "timeUp", at: m(74.8), t: [214, 229, 239, 5240, 5262, 5710], pulses: 0, hz: 0 },
    { in: true, end: "quiet", at: m(49), t: [0, 171, 322, 2130, 3960, 4340], pulses: 50, hz: 25.0 },
    { in: true, end: "neverCame", at: m(31), t: [0, null, null, null, 2000, null], pulses: 0, hz: 0 },
    { in: false, end: "letGo", at: m(12), t: [388, 403, 413, 1702, 1724, 2160], pulses: 0, hz: 0 },
  ];
  const data = (at, w, type, len, arg = 0, src = 0x3f2a, dev = 1) => ({ kind: "data", n: ++nd, at, way: w, msg: MSG[type], dev, src, seq: w === "sent" ? ++seq & 255 : (at / 1000) & 255, len, arg, level: rnd(w === "sent" ? -38 : -50, 2), margin: rnd(21, 2) });
  return (phase, s, step) => {
    const now = T0 + Math.round(s * 1000);
    const state = (r = {}) => send(MSG.LINE, encodeLine({
      nowMs: now, line: "phones", step: 0, nextWhy: "routine", wait: { inUse: ["ptt", "cave", "radio", "call", "ringin"].includes(phase) }, nextMs: Math.max(0, 300000 - (now - lastCheckMs)), sinceMs: now - lastCheckMs, how: 1,
      threshold: -28.5, shortBelow: -32, echo: lastEcho, low: null, delayMs: 40.9, removed: 24, seesEcho: -31.8, ring: 0, ringIn: { heard: phase === "ringin", sound: phase === "ringin", latch: phase === "ringin" },
      data: { auto: true, lineOn: phase !== "asleep" }, band: rnd(-116, 1), sent, cameBack: back, heard, broken: 1, starts: sent + heard + 1, statusS: 30 - (Math.floor(s) % 30), batteryS: 60 - (Math.floor(s) % 60), helloS: 412, ...r,
    }));
    if (first) {
      lastCheckMs = T0 - 80000;
      state();
      for (const e of past()) log({ ...e, old: e.at < m(60), at: e.at < m(60) ? Math.floor((Date.now() - (T0 - e.at)) / 1000) : e.at });
      for (const e of rings) log({ kind: "ring", n: ++nr, ...e, old: e.at < m(60), at: e.at < m(60) ? Math.floor((Date.now() - (T0 - e.at)) / 1000) : e.at });
      for (let k = 6; k > 0; k--) log(data(T0 - k * 9000, k % 3 ? "received" : "sent", k % 2 ? "STATUS" : "BATTERY", k % 2 ? 49 : 22, 0, k % 3 === 1 ? 0x51c0 : k % 3 ? 0x90d4 : 0x3f2a, k % 3 === 1 ? 2 : 1));
      log({ kind: "data", n: ++nd, at: T0 - 4000, way: "broken", msg: 0, dev: 0, src: 0, seq: 0, len: 0, arg: 0, level: null, margin: null });
      first = false;
    }
    if (phase !== was) {
      if (phase === "ringin") heard++, log(data(now - 160, "received", "RING", 11, 5000, 0x90d4)), (ring = { kind: "ring", n: ++nr, in: true, end: "goingOn", at: now, t: [0, 170, 310, null, null, null], pulses: 4, hz: 25 }), log(ring);
      if (was === "ringin" && ring) log({ ...ring, end: "answered", t: [0, 170, 310, 5890, 5960, 6380], pulses: 144 }), (ring = null);
      if (phase === "idle2") {
        sent++, back++, log(data(now, "sent", "MUTE", 11, 250));
        state({ step: 2, data: { auto: true, lineOn: true, sending: true }, band: -38 });
        setTimeout(() => {
          lastEcho = rnd(-32.2, 0.3), lastCheckMs = now;
          log(check(now + 400, "routine", "phones", lastEcho));
        }, 700);
      }
      was = phase;
    }
    if (step % 32 === 0 && phase !== "asleep") sent++, back++, log(data(now, "sent", step % 64 ? "BATTERY" : "STATUS", step % 64 ? 22 : 49));
    if (step % 20 === 10 && phase !== "asleep") heard++, log(data(now, "received", "STATUS", 49, 0, step % 40 === 10 ? 0x51c0 : 0x7a12, 2));
    if (step % 4 === 2) state();
  };
}
