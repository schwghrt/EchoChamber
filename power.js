// Power tab (Sam, 2026-12-27: "I'd like a power tab. Need to figure out how to
// monitor/record the power usage"): what the Bridge draws from its battery. It
// records that itself (src/power/power_log.h): the last 3 stretches on battery, each with
// an average per activity and the current over time. After `mon power on` the
// unit sends them all, then the one going on once a second.
//
// On USB the battery feeds nothing, so there's nothing to measure. "Run from the
// battery" (`onbattery on`) has the charger ignore USB, so it shows live here.
//
// On top, as on the Monitor tab (Sam, 2026-12-28): the battery and whether it's
// charging, from STATUS (an Echo Phone sends that too), and the power state.

import { MSG, POWER_USES, encodePowerUse, encodePowerTrend } from "./packets.js";
import { span, powerHtml } from "./sleep.js";

const $ = (id) => document.getElementById(id);
const NAME = { asleep: "Asleep", quiet: "Quiet", awake: "Awake, idle or listening", talking: "Talking here", radio: "Sending to the radio", call: "Cell call", ringOut: "Ringing out", ringIn: "Ringing here" };
const FULL_MAH = 3450; // NCR18650GA, if the gauge doesn't say

let runs = new Map(); // n -> { ...MSG_POWER_USE, at, pts, ptsMs, secs }
let picked = null, power = null, cell = null, sample = false, api = null, busy = false, hover = null;

const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text != null) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const ma = (x) => (x == null ? "–" : `${x < 100 ? x.toFixed(1) : Math.round(x)} mA`);
const mah = (x) => `${x < 10 ? x.toFixed(2) : x < 100 ? x.toFixed(1) : Math.round(x)} mAh`;
const lasts = (cap, x) => {
  if (!(x > 0) || cap == null) return "–";
  const h = cap / x;
  return h >= 72 ? `${(h / 24).toFixed(1)} days` : h >= 10 ? `${Math.round(h)} h` : `${h.toFixed(1)} h`;
};
// The Bridge skips the first 2 s of a run (SETTLE_MS in power_log.h), so they don't count here either.
const average = (r) => (r.ms >= 4000 ? (r.uAh / 1000) * (3600000 / (r.ms - 2000)) : null);
// mAh in the battery now, whichever run is shown: the gauge's own figure while a run is
// live, else from the charge level. null = not known.
const leftNow = () => {
  const r = runs.size ? newest() : null, full = r?.fullMah || FULL_MAH, pct = cell?.in ? cell.pct : null;
  return r?.live && r.mah != null ? r.mah : pct != null ? (full * pct) / 100 : r?.live && r.pct != null ? (full * r.pct) / 100 : null;
};
const newest = () => runs.get(Math.max(...runs.keys()));
const shown = () => runs.get(picked) || newest();
const began = (r) => (r.utc ? new Date(r.utc * 1000) : r.live ? new Date(r.at - r.ms) : null);
const when = (d) => d.toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
// Without a date: the unit's clock wasn't set yet. It's lost at every restart, and set at each connect.
const title = (r) => (began(r) ? when(began(r)) : `Run ${r.n}, date unknown`);

// ---------------------------------------------------------------- drawing
function tiles(box, list) {
  box.replaceChildren(...list.map(([v, label]) => {
    const d = el("div");
    d.append(el("b", v), el("span", label));
    return d;
  }));
}
// [words, chip]
const SUPPLY = { battery: ["On battery", ""], usb: ["On USB, not charging", "warn"], charging: ["Charging", "on"], full: ["Charged, on USB", "on"] };
function drawCell() {
  $("w-cell").hidden = !cell;
  if (!cell) return;
  const { in: there, pct, mv, ma: now, chg } = cell;
  // "Run from the battery": the cable is in, but the charger ignores it.
  const [words, cls] = !there ? ["No battery, on USB", "warn"] : power?.cable && power.onBattery ? ["On battery, cable in", ""] : SUPPLY[chg] || [chg || "Unknown", ""];
  $("w-chg").replaceChildren(el("span", words, `chip ${cls}`));
  $("w-gauge").hidden = !there;
  $("w-gauge").className = `batt${pct == null ? "" : pct <= 5 ? " crit" : pct <= 20 ? " low" : ""}`;
  $("w-gauge").firstElementChild.style.width = `${Math.max(0, Math.min(100, pct ?? 0))}%`;
  tiles($("w-cellt"), there ? [
    [pct == null ? "–" : `${pct} %`, "charge"],
    [mv ? `${(mv / 1000).toFixed(2)} V` : "–", "voltage"],
    [now == null ? "–" : `${Math.abs(now)} mA`, now == null ? "current" : now < 0 ? "out of the battery" : now > 0 ? "into the battery" : "in or out"],
  ] : []);
  $("w-pst").hidden = !power;
  if (power) $("w-pst").innerHTML = powerHtml(power);
}
function drawButton() {
  const cable = !!power?.cable;
  $("w-bat").hidden = !power || (power.onBattery && !cable);
  $("w-onbat").textContent = cable ? "Back to USB power" : "Run from the battery";
  $("w-onbat").className = cable ? "" : "go";
  $("w-onbat").disabled = busy;
  $("w-batp").textContent = cable ? "The Bridge ignores USB power and isn't charging. It goes back by itself after an hour, at 10 % battery, or when you unplug it." :
    "Keeps the cable in but takes the power from the battery, so you can watch the current here. The Bridge behaves as on battery: it dims, goes quiet and sleeps. It doesn't charge meanwhile.";
}
function drawRuns() {
  $("w-none").hidden = runs.size > 0;
  $("w-none").textContent = power?.onBattery ? "Waiting for the first reading." : "Nothing recorded yet: on USB power nothing comes from the battery. Unplug the Bridge for a few minutes, or press the button above.";
  $("w-body").hidden = !runs.size;
  if (!runs.size) return;
  // Live comes first and is always there, gray while nothing is recorded: else a
  // finished run on USB looks like a graph that got stuck (Sam, 2026-12-28).
  const r = shown(), live = newest().live, usb = !live && power?.onBattery === false;
  const list = [...runs.values()].filter((x) => !x.live).sort((a, b) => b.n - a.n), key = [live, usb, r.n, ...list.map(title)].join();
  $("w-usb").hidden = !usb;
  if ($("w-runs").dataset.key !== key) {
    $("w-runs").dataset.key = key;
    const button = (text, on, pick, cls) => {
      const b = el("button", text, cls);
      b.setAttribute("aria-pressed", String(on));
      b.addEventListener("click", () => ((picked = pick), (hover = null), draw()));
      return b;
    };
    const first = button("Live", !!r.live, null, `wlive${live ? " on" : usb ? " usb" : ""}`);
    first.disabled = !live;
    $("w-runs").replaceChildren(first, ...list.map((x) => button(title(x), x === r, x.n)));
  }
  const avg = average(r), full = r.fullMah || FULL_MAH;
  tiles($("w-sum"), [
    ...(r.live ? [[r.ma == null ? "…" : `${r.ma} mA`, `right now: ${(NAME[r.now] || r.now).toLowerCase()}`]] : []),
    [ma(avg), "average"], [mah(r.uAh / 1000), "used"], [span(r.ms), "on battery"],
    ...(r.live ? [[r.ms >= 60000 ? lasts(leftNow(), avg) : "–", "left at this average"]] : []),
    [r.ms >= 60000 ? lasts(full, avg) : "–", "a full battery would last"],
  ]);
  const facts = [];
  if (r.startPct != null && r.pct != null) facts.push(`Battery ${r.startPct} % to ${r.pct} %${r.startMv && r.mv ? `, ${(r.startMv / 1000).toFixed(2)} V to ${(r.mv / 1000).toFixed(2)} V` : ""}.`);
  // The gauge's own estimate of what's left: a check on the sum, once it's more than its noise.
  if (r.startMah != null && r.mah != null && r.startMah - r.mah >= 30) facts.push(`For comparison, the gauge's own estimate of what's left went down by ${r.startMah - r.mah} mAh.`);
  if (r.cable) facts.push(r.live ? "The cable is in, with this page connected." : "The cable was in, with this page connected.");
  $("w-facts").textContent = facts.join(" ");
  const left = leftNow(), total = r.uses.reduce((a, u) => a + (u.avg || 0) * u.ms, 0);
  $("w-rows").replaceChildren(...r.uses.filter((u) => u.ms > 0).map((u) => {
    const tr = el("tr", null, r.live && r.now === u.use ? "on" : ""), used = el("td"), bar = el("span", null, "wshare"), fill = el("i");
    if (u.avg != null) {
      fill.style.width = `${total ? (100 * u.avg * u.ms) / total : 0}%`;
      bar.append(fill);
      used.append(bar, mah((u.avg * u.ms) / 3600000));
    } else used.textContent = "–";
    const name = el("td", NAME[u.use] || u.use);
    // Asleep, those readings leave out the blinks; the average has them in (power_log.h).
    const range = el("td", u.avg == null ? "–" : `${u.lo} to ${u.hi} mA`);
    if (u.use === "asleep" && u.avg != null) range.append(document.createTextNode(" "), el("small", "between blinks"));
    if (u.avg == null) name.append(document.createTextNode(" "), el("small", "too short to measure"));
    tr.append(name, el("td", ma(u.avg)), range, el("td", span(u.ms)), used, el("td", u.avg == null ? "–" : lasts(left, u.avg)), el("td", u.avg == null ? "–" : lasts(full, u.avg)));
    return tr;
  }));
  drawChart(r);
}

const nice = (x) => {
  const p = 10 ** Math.floor(Math.log10(x)), m = x / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10) * p;
};
// The unit keeps a point per 10 s, and longer ones as the run goes on, so that a week
// fits in its memory. The readings this page got itself, one a second, are finer: the
// graph has those wherever they cover a point, and after the last one (Sam, 2026-12-28).
// Asleep they come every 12 s and leave out the blinks: only used until the point is there.
const SECS = 1800, GAP_MS = 2500, GAP_ASLEEP_MS = 20000;
function takeSecond(r, secs) {
  const last = secs[secs.length - 1], asleep = r.now === "asleep";
  if (!r.live || r.ma == null || r.ms < 2000 || (last && r.ms <= last.to)) return secs;
  const from = last && r.ms - last.to <= (asleep || last.asleep ? GAP_ASLEEP_MS : GAP_MS) ? last.to : r.ms - 1000, v = Math.max(0, r.ma);
  secs.push({ from, to: r.ms, avg: v, hi: v, pct: r.pct, uses: 1 << Math.max(0, POWER_USES.indexOf(r.now)), sec: true, asleep });
  if (secs.length > SECS) secs.shift();
  return secs;
}
// What the graph draws: { from, to, avg, hi, pct, uses }, ms since the start, one right
// after the other. Moments without a reading, up to a few seconds as it falls
// asleep or wakes, carry on from the one before.
function segments(r) {
  const out = [], put = (s) => {
    const last = out[out.length - 1], from = last ? last.to : 0;
    if (s.to <= from) return;
    if (last && s.from > from) last.to = s.from;
    out.push({ ...s, from: last ? last.to : 0 });
  };
  let i = 0;
  // The readings between two times, cut off there.
  const between = (from, to) => {
    const got = [];
    while (i < r.secs.length && r.secs[i].to <= from) i++;
    for (let k = i; k < r.secs.length && r.secs[k].from < to; k++) got.push({ ...r.secs[k], from: Math.max(r.secs[k].from, from), to: Math.min(r.secs[k].to, to) });
    return got;
  };
  r.pts.forEach((p, k) => {
    const from = k * r.ptsMs, to = from + r.ptsMs, got = between(from, to).filter((s) => !s.asleep);
    const known = got.reduce((a, s) => a + s.to - s.from, 0);
    if (known < 0.8 * r.ptsMs) return put({ ...p, from, to });
    got[0].from = from, got[got.length - 1].to = to;
    got.forEach(put);
  });
  between(r.pts.length * r.ptsMs, Infinity).forEach(put);
  return out;
}
const H = 230, L = 56, B = 44, T = 12;
let geo = null;
function drawChart(r) {
  const box = $("w-chart"), W = Math.max(300, box.clientWidth || 700);
  const segs = segments(r);
  $("w-key").hidden = !segs.some((p) => p.uses === 1);
  if (!segs.length) {
    geo = null;
    return box.replaceChildren(el("p", r.live ? "The chart starts in a few seconds." : `The chart starts after ${Math.round(r.slotMs / 1000)} s.`, "wfacts"));
  }
  const top = Math.max(...segs.map((p) => p.avg), 4), step = nice(top / 4), max = step * Math.ceil(top / step);
  const span_ = segs[segs.length - 1].to, x = (t) => L + ((W - L - 8) * t) / span_, y = (v) => T + (H - T - B) * (1 - v / max);
  const S = [], base = y(0);
  for (let v = 0; v <= max + step / 2; v += step) S.push(`<line x1="${L}" x2="${W - 8}" y1="${y(v)}" y2="${y(v)}" stroke="#2a3136"/><text x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${+v.toFixed(1)}${v + step / 2 > max ? " mA" : ""}</text>`);
  const d = segs.map((p, i) => `${i ? "L" : "M"}${x(p.from).toFixed(1)} ${y(p.avg).toFixed(1)}H${x(p.to).toFixed(1)}`).join(""), area = `${d}V${base}H${L}Z`;
  S.push(`<path d="${area}" fill="#6cc3b5" opacity=".14"/><path d="${d}" fill="none" stroke="#6cc3b5" stroke-width="2" stroke-linejoin="round"/>`);
  segs.forEach((p) => p.uses === 1 && S.push(`<rect x="${x(p.from).toFixed(1)}" y="${base + 4}" width="${(x(p.to) - x(p.from) + 0.4).toFixed(1)}" height="7" fill="#3f7f93"/>`));
  const units = [10, 30, 60, 120, 300, 600, 1800, 3600, 7200, 14400, 28800, 86400].map((s) => s * 1000), every = units.find((u) => span_ / u <= Math.max(3, W / 110)) || 86400000;
  const label = (t) => (every < 60000 ? `${t / 1000} s` : every < 3600000 ? `${t / 60000} min` : `${t / 3600000} h`);
  for (let t = 0; t <= span_; t += every) if (x(t) < W - 24) S.push(`<text x="${x(t)}" y="${H - 8}" text-anchor="${t ? "middle" : "start"}">${label(t)}</text>`);
  S.push(`<line id="w-cross" y1="${T}" y2="${base}" stroke="#e8e2d6" stroke-width="1" visibility="hidden"/>`);
  let svg = box.querySelector("svg");
  if (!svg) {
    box.innerHTML = `<svg tabindex="0" role="img"></svg><div id="w-tip" hidden></div>`;
    svg = box.querySelector("svg");
  }
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("aria-label", `Current over ${span(span_)}, average ${ma(average(r))}. The table below has the figures. Arrow keys step through it.`);
  svg.innerHTML = S.join("");
  geo = { r, W, x, segs, span: span_ };
  drawTip();
}
function drawTip() {
  const tip = $("w-tip"), cross = $("w-cross");
  if (!tip || !cross) return;
  const p = hover != null && geo ? geo.segs[hover] : null;
  tip.hidden = !p;
  cross.setAttribute("visibility", p ? "visible" : "hidden");
  if (!p) return;
  const { r, W, x } = geo, t = p.from, px = x((p.from + p.to) / 2), b = began(r);
  cross.setAttribute("x1", px), cross.setAttribute("x2", px);
  tip.replaceChildren(el("b", ma(p.avg)), ...(p.sec ? [] : [el("div", `highest second ${p.hi} mA`)]), el("div", POWER_USES.filter((_, i) => p.uses & (1 << i)).map((u) => NAME[u]).join(", ")),
    el("div", `${b ? new Date(+b + t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: p.to - p.from < 60000 ? "2-digit" : undefined }) : `after ${span(t)}`}${p.pct == null ? "" : `, battery ${p.pct} %`}`));
  const scale = $("w-chart").clientWidth / W, left = px * scale;
  tip.style.left = left > $("w-chart").clientWidth / 2 ? "auto" : `${left + 12}px`;
  tip.style.right = left > $("w-chart").clientWidth / 2 ? `${$("w-chart").clientWidth - left + 12}px` : "auto";
}
function draw() {
  if ($("p-power").hidden || $("w-live").hidden) return;
  drawCell();
  drawButton();
  drawRuns();
}
export const drawPowerTab = draw;

// ---------------------------------------------------------------- in and out
export function takePowerUse(r) {
  const was = runs.get(r.n);
  // The same number again but shorter: a new run took a short one's place.
  const same = was && r.ms >= was.ms;
  runs.set(r.n, { ...r, at: Date.now(), pts: same ? was.pts : [], ptsMs: same ? was.ptsMs : r.slotMs, secs: takeSecond(r, same ? was.secs : []) });
  for (const x of runs.values()) if (x.n < r.n) x.live = false;
  while (runs.size > 3) runs.delete(Math.min(...runs.keys())); // as many as the unit keeps
  draw();
}
export function takePowerTrend(t) {
  const r = runs.get(t.n);
  if (!r) return;
  if (t.slotMs !== r.ptsMs || t.from === 0) (r.pts = []), (r.ptsMs = t.slotMs);
  r.pts.length = Math.min(r.pts.length, t.from);
  r.pts.push(...t.pts);
  draw();
}
// The battery part of each STATUS, 4 a second: only drawn when it changed.
export function takeCell(b) {
  const was = cell;
  cell = b;
  if (!$("p-power").hidden && !$("w-live").hidden && JSON.stringify(was) !== JSON.stringify(b)) was?.pct === b?.pct ? drawCell() : draw();
}
export function takePowerState(p) {
  power = p;
  if (p.onBattery === false && runs.size) newest().live = false;
  draw();
}
export function clearPower(isSample = false) {
  sample = isSample;
  runs = new Map();
  picked = power = cell = hover = null;
  $("w-msg").textContent = $("w-batmsg").textContent = "";
  $("w-none").hidden = false;
  $("w-body").hidden = true;
}
// Right after `mon on` was answered, so the unit is awake.
export async function powerLive(link) {
  try {
    await link.send("mon power on\r");
    const m = await link.waitFor(/MONITOR power.*|usage: mon.*/, 2500);
    if (/power on/.test(m[0])) return;
    $("w-msg").className = "msg note";
    $("w-msg").textContent = /doesn't have/.test(m[0]) ? "The Echo Phone doesn't report this yet. It works on an Echo Bridge." : "This unit's firmware doesn't report this yet. It needs a newer one. The sample data shows what it looks like.";
  } catch {
    $("w-msg").className = "msg bad";
    $("w-msg").textContent = "The unit didn't answer. Disconnect and connect to try again.";
  }
}
async function onBattery(on) {
  const link = api?.current()?.link, m = $("w-batmsg");
  if (sample || !link || busy) return;
  busy = true;
  m.textContent = "";
  drawButton();
  try {
    // Asleep, the first characters only wake it.
    if (power?.state === "asleep" || power?.state === "ready") {
      await link.send("\r\r\r\r");
      await new Promise((ok) => setTimeout(ok, power?.state === "ready" ? 5000 : 1000));
      await link.send("\r");
    }
    await link.send(on ? "onbattery on\r" : "onbattery off\r");
    const r = await link.waitFor(/ONBATTERY (can't: .*|on\b.*|off\b.*)/, 4000);
    m.className = "msg note";
    if (/^can't/.test(r[1])) m.textContent = `Can't run from the battery: ${r[1].slice(7).trim()}.`;
  } catch {
    m.className = "msg bad";
    m.textContent = "The unit didn't answer. Try again.";
  }
  busy = false;
  drawButton();
}
function save() {
  if (!runs.size) return;
  const r = shown(), b = began(r);
  const rows = [
    ["run", r.n], ["start", b ? b.toISOString() : ""], ["seconds", Math.round(r.ms / 1000)], ["used_mah", (r.uAh / 1000).toFixed(3)], ["average_ma", average(r)?.toFixed(2) ?? ""], ["cable_in", r.cable ? 1 : 0],
    ["battery_pct", r.startPct ?? "", r.pct ?? ""], ["battery_mv", r.startMv ?? "", r.mv ?? ""], ["gauge_left_mah", r.startMah ?? "", r.mah ?? ""], [],
    ["activity", "average_ma", "lowest_ma", "highest_ma", "seconds"], ...r.uses.map((u) => [u.use, u.avg ?? "", u.avg == null ? "" : u.lo, u.avg == null ? "" : u.hi, Math.round(u.ms / 1000)]), [],
    ["from_seconds", "average_ma", "highest_ma", "battery_pct", "activities"], ...r.pts.map((p, i) => [(i * r.ptsMs) / 1000, p.avg, p.hi, p.pct ?? "", POWER_USES.filter((_, k) => p.uses & (1 << k)).join(" ")]),
  ];
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([rows.map((x) => x.join(",")).join("\n") + "\n"], { type: "text/csv" }));
  a.download = `echo-power-${sample ? "sample-" : ""}run${r.n}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export function initPower(hooks) {
  api = hooks;
  $("w-save").addEventListener("click", save);
  $("w-onbat").addEventListener("click", () => onBattery(!power?.cable));
  const box = $("w-chart"), at = (e) => {
    if (!geo) return;
    const f = ((e.clientX - box.getBoundingClientRect().left) / box.clientWidth) * geo.W;
    const t = ((f - L) / (geo.W - L - 8)) * geo.span, i = geo.segs.findIndex((s) => t < s.to);
    hover = i < 0 ? geo.segs.length - 1 : i;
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
    hover = Math.max(0, Math.min(geo.segs.length - 1, (hover ?? (by > 0 ? -1 : geo.segs.length)) + by));
    drawTip();
  });
  addEventListener("resize", draw);
}

// ---------------------------------------------------------------- sample data
// Made up: a night on battery from before, and a run going on that follows the
// Monitor's sample minute.
const LOAD = { asleep: 10.6, quiet: 128, awake: 171, talking: 214, radio: 236, call: 242, ringOut: 610, ringIn: 345 };
export function powerSample(send) {
  const make = (n, slotMs, plan, more) => {
    const uses = POWER_USES.map((use) => ({ use, ms: 0, avg: null, lo: 0, hi: 0 })), pts = [];
    let uAh = 0;
    const add = (mix, k = 1) => {
      let avg = 0, hi = 0, bits = 0;
      for (const [use, part] of mix) {
        const i = POWER_USES.indexOf(use), v = LOAD[use] * (0.97 + 0.06 * Math.random()), u = uses[i], t = part * slotMs * k;
        avg += v * part, hi = Math.max(hi, Math.round(v * 1.12)), bits |= 1 << i;
        u.avg = u.avg == null ? v : (u.avg * u.ms + v * t) / (u.ms + t);
        u.lo = u.ms ? Math.min(u.lo, Math.round(v * 0.9)) : Math.round(v * 0.9), u.hi = Math.max(u.hi, Math.round(v * 1.12));
        u.ms += t;
      }
      uAh += (avg * slotMs * k) / 3600;
      if (k === 1) pts.push({ avg, hi, uses: bits, pct: Math.max(0, Math.round(more.startPct - uAh / 34500)) });
    };
    plan.forEach((m) => add(m));
    const msg = (live, now, mA) => {
      const used = Math.round(uAh / 1000);
      return { n, slotMs, live, now, ma: mA, utc: more.utc, old: !live, ms: Math.round(uses.reduce((a, u) => a + u.ms, 0)), uAh: Math.round(uAh), startMv: more.mv, mv: more.mv - Math.round(used / 5), startMah: more.mah, mah: more.mah - used, fullMah: 3380, startPct: more.startPct, pct: Math.round(more.startPct - used / 34.5), points: pts.length, uses };
    };
    return { add, pts, msg };
  };
  const night = make(1, 320000, Array.from({ length: 104 }, (_, i) =>
    i < 3 ? [["awake", 0.8], ["talking", 0.2]] : i === 41 ? [["ringIn", 0.05], ["talking", 0.25], ["awake", 0.4], ["asleep", 0.3]] : i === 77 ? [["awake", 0.5], ["radio", 0.2], ["asleep", 0.3]] : i > 100 ? [["awake", 0.7], ["radio", 0.2], ["ringOut", 0.02], ["quiet", 0.08]] : i % 19 === 0 ? [["quiet", 0.3], ["asleep", 0.7]] : [["asleep", 1]]),
    { startPct: 93, mv: 4060, mah: 3140, utc: Math.floor(Date.now() / 1000) - 14 * 3600 });
  const now = make(2, 10000, Array.from({ length: 34 }, (_, i) => [[["awake", "ringIn", "talking", "radio", "call", "quiet"][Math.floor(i / 2) % 6], 1]]), { startPct: 79, mv: 3930, mah: 2690, utc: Math.floor(Date.now() / 1000) - 340 });
  let first = true, sec = 0;
  const trend = (n, slotMs, pts, from) => { for (let i = from; i < pts.length; i += 24) send(MSG.POWER_TREND, encodePowerTrend({ n, slotMs, from: i, pts: pts.slice(i, i + 24) })); };
  return (phase) => {
    const use = { idle: "awake", ringin: "ringIn", ptt: "talking", cave: "radio", radio: "awake", call: "call", idle2: "quiet", ready: "quiet", asleep: "asleep" }[phase];
    if (first) send(MSG.POWER_USE, encodePowerUse(night.msg(false, "asleep"))), trend(1, 320000, night.pts, 0);
    now.add([[use, 1]], 0.1);
    if (++sec % 10 === 0 && now.pts.length < 119) now.pts.push({ avg: LOAD[use], hi: Math.round(LOAD[use] * 1.12), uses: 1 << POWER_USES.indexOf(use), pct: 78 });
    send(MSG.POWER_USE, encodePowerUse(now.msg(true, use, Math.round(LOAD[use] * (0.97 + 0.06 * Math.random())))));
    trend(2, 10000, now.pts, first ? 0 : now.pts.length - 1);
    first = false;
  };
}
