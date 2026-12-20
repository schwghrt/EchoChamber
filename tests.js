// Self-test tab (web/flasher, Echo Chamber). Sam 2026-12-19: run the audio
// self-tests from the page and see how they went, graphically.
//
// The page sends `selftest <suite> ui` for each suite; the unit prints its
// normal console lines plus one "ST|..." line per check
// (src/audio/dsp_selftest.h):
//   ST|<suite>|begin|<title>
//   ST|<suite>|check|<pass|fail|skip>|<reading>|<lowest ok>|<highest ok>|<unit>|<name>|<detail>
//   ST|<suite>|prof|<group>|<name>|<us>
//   ST|<suite>|end|<failed>|<checks>
// Everything drawn here comes from those lines. The last full result for
// each kind of unit is kept in this browser, so a run can be compared with
// the one before (the point of the test: catch what a change broke).

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
const IDLE_MS = 30000; // no test line for this long = the unit stopped answering

// Suites in run order. `checks` is only for the progress bar before the
// first run (after that, the last run's count is used).
const SUITES = [
  { id: "audio", title: "Routing", time: "about 3 s", checks: 25,
    what: "A tone into each input in turn; checks which outputs it reaches against the mix-minus table." },
  { id: "dsp", title: "Audio blocks", time: "about 15 s", checks: 37,
    what: "Each processing block on made-up signals: still does its job, still fits its time. Then the live load. Silent." },
  { id: "echo", title: "Echo cancellers", time: "about 12 s", checks: 2,
    what: "Hiss out of the cave line and the earpiece or speaker; how much echo each canceller removes on this unit.",
    warn: "Plays 3.5 s of hiss on the cave line. Headset in: hiss in the earpiece, so take it off your head." },
  { id: "beam", title: "Mic beam", time: "about 5 s", checks: 4,
    what: "Hiss from the unit's own speaker as a talker off to one side; both mics must hear it and the beam must turn to it.",
    warn: "Unplug the headset first. Plays 4 s of hiss on the speaker." },
];
const SUITE = Object.fromEntries(SUITES.map((s) => [s.id, s]));

// Audio-block groups: the part of a check's name before ": ".
const GROUPS = {
  "echo canceller": ["Echo canceller", "A private copy on a made-up echo: learns it, keeps working while both ends talk, follows a changed line."],
  "resample in": ["48 → 16 kHz (into the mixer)", "Speech band level, and the 10 kHz and modem tones kept out."],
  "resample out": ["16 → 48 kHz (to the codecs)", "Speech band level, and the mirror images kept out."],
  beam: ["Two-mic beam (made-up talker)", "A talker at −50°, 0° and +60°: the beam must pick the nearest of its five, and match mic B to A."],
  squeal: ["Squeal suppressor", "Ignores hiss; catches a 2 kHz squeal fast and notches it."],
  limiter: ["Output limiter", "Never past its ceiling; lets go afterwards."],
  leveller: ["Leveller (ALC)", "Brings quiet speech to −20 dBFS, ignores a click, turns loud speech down."],
  "voice band filter": ["Voice band filter", "The 300–3400 Hz send filter on the cave line and radio."],
  modem: ["Line modem", "A data frame through 30 dB of line loss and noise."],
  "audio task load": ["Live load", "The real audio task, right now, whatever the unit is doing."],
};

let api = null;
let run = null; // { suites: {id: {...}}, raw: [], started, unit, demo }
let last = null; // previous complete result for this kind of unit (localStorage)
let waiter = null; // { suite, resolve, reject, timer }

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
function saveLast(dev, r) {
  try {
    const vals = {};
    for (const s of Object.values(r.suites)) for (const c of s.checks) if (Number.isFinite(c.v)) vals[s.id + "|" + c.name] = c.v;
    const counts = Object.fromEntries(Object.values(r.suites).map((s) => [s.id, s.checks.length]));
    localStorage.setItem(KEY(dev), JSON.stringify({ at: r.started.toISOString(), vals, counts }));
  } catch {}
}

// ---------------------------------------------------------------- parsing
const num = (s) => (s === "" || s == null ? NaN : parseFloat(s));
function newSuite(id) {
  return { id, title: SUITE[id]?.title || id, state: "wait", checks: [], prof: [], fails: 0, total: 0 };
}
function take(line) {
  if (!run) return;
  const t = line.trim();
  if (!t.startsWith("ST|")) {
    if (t && !/BUS [0-9A-F]{18,}/i.test(t)) run.raw.push(t);
    return;
  }
  run.raw.push(t);
  const f = t.split("|");
  const id = f[1], kind = f[2];
  const s = (run.suites[id] ||= newSuite(id));
  if (kind === "begin") {
    s.state = "running";
    s.started = Date.now();
  } else if (kind === "check") {
    s.checks.push({ result: f[3], v: num(f[4]), lo: num(f[5]), hi: num(f[6]), unit: f[7] || "", name: f[8] || "", detail: f.slice(9).join("|") });
  } else if (kind === "prof") {
    s.prof.push({ group: f[3], name: f[4], us: num(f[5]) });
  } else if (kind === "end") {
    s.fails = +f[3] || 0;
    s.total = +f[4] || 0;
    s.state = s.checks.some((c) => c.result === "skip") && !s.total ? "skip" : s.fails ? "fail" : "pass";
    s.secs = s.started ? (Date.now() - s.started) / 1000 : 0;
  }
  if (waiter && waiter.suite === id) {
    clearTimeout(waiter.timer);
    if (kind === "end") {
      const w = waiter;
      waiter = null;
      w.resolve();
    } else armIdle();
  }
  schedule();
}
function armIdle() {
  clearTimeout(waiter.timer);
  waiter.timer = setTimeout(() => {
    const w = waiter;
    waiter = null;
    w.reject(new Error("the unit stopped answering"));
  }, IDLE_MS);
}

// One suite: send, wait for its begin (or the old firmware's answer), then its end.
async function runSuite(link, id) {
  run.suites[id] = newSuite(id);
  run.suites[id].state = "running";
  schedule();
  const done = new Promise((resolve, reject) => {
    waiter = { suite: id, resolve, reject };
    armIdle();
  });
  const drop = () => {
    clearTimeout(waiter?.timer);
    waiter = null;
  };
  try {
    await link.send(`selftest ${id} ui\r`);
    // Firmware from before this tab answers with its usage line instead.
    const first = await Promise.race([
      link.waitFor(/^\s*ST\|\w+\|begin|selftest \[all\|audio\|dsp\|echo\|beam\]\s*$|unknown command/, 8000).then((m) => m[0]),
      done.then(() => "ST|done"),
    ]);
    if (!first.startsWith("ST|")) throw new Error("old");
    await done;
  } catch (e) {
    drop();
    throw e.message === "timeout" ? new Error("the unit didn't start the test") : e;
  }
}

// ---------------------------------------------------------------- run
async function start(ids) {
  if (run?.busy) return;
  const out = $("x-msg");
  if (!api.current()) {
    msg(out, "");
    await api.connect();
    if (!api.current()) return msg(out, "Not connected. See the Update tab for what went wrong.", "bad");
  }
  const { link, info } = api.current();
  last = loadLast(info.device);
  run = { suites: {}, raw: [], started: new Date(), unit: info, busy: true, order: ids, demo: false };
  for (const id of ids) run.suites[id] = newSuite(id);
  setButtons();
  msg(out, "");
  $("x-results").hidden = false;
  draw();
  $("x-verdict").scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    for (const id of ids) {
      msg(out, `Running: ${SUITE[id].title}…`);
      await runSuite(link, id);
    }
    msg(out, "");
    if (ids.length === SUITES.length) saveLast(info.device, run);
  } catch (e) {
    const cur = Object.values(run.suites).find((s) => s.state === "running");
    if (cur) cur.state = "error";
    if (e.message === "old") $("x-results").hidden = true;
    if (e.message === "old") msg(out, "This unit's firmware doesn't have the self-test for this page yet. Update it on the Update tab first.", "note");
    else msg(out, "Test stopped: " + e.message + ". Check the cable, wake the unit, and run it again.", "bad");
  } finally {
    run.busy = false;
    run.ended = new Date();
    setButtons();
    draw();
  }
}
function setButtons() {
  const busy = !!run?.busy;
  for (const b of document.querySelectorAll("#p-tests [data-run]")) b.disabled = busy;
  $("x-demo").disabled = busy;
  $("x-save").disabled = $("x-copy").disabled = busy || !run;
}
function msg(el, text, kind = "") {
  el.className = "msg " + kind;
  el.textContent = text;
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
  const val = c.result === "skip" ? "" : `<div class="xv"><b>${esc(fmt(c.v, c.unit))}</b> <span>${esc(limitText(c))}</span> ${delta(c, prev)}</div>`;
  return `<div class="xr ${c.result}"><span class="xi" aria-label="${c.result}">${ICON[c.result] || "?"}</span>
    <div class="xn"><b>${esc(label || c.name)}</b><small>${esc(c.detail)}</small></div>
    <div class="xg">${val}${gauge(c, prev)}</div></div>`;
}

function suiteTile(s) {
  const def = SUITE[s.id];
  const expected = last?.counts?.[s.id] || def.checks;
  const n = s.checks.length;
  const pct = s.state === "pass" || s.state === "fail" || s.state === "skip" ? 100 : Math.min(95, (n / expected) * 100);
  const word = { wait: "Waiting", running: `Running… ${n} of ~${expected}`, pass: `Passed, ${s.total} checks`, fail: `${s.fails} of ${s.total} failed`, skip: "Skipped", error: "Stopped" }[s.state];
  return `<div class="tile ${s.state}"><div class="th"><b>${esc(def.title)}</b><span class="pill ${s.state}">${esc(word)}</span></div>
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

function draw() {
  if (!run) return;
  const order = run.order || SUITES.map((x) => x.id);
  const list = order.map((id) => run.suites[id]).filter(Boolean);
  $("x-tiles").innerHTML = list.map(suiteTile).join("");
  const done = list.filter((s) => ["pass", "fail", "skip", "error"].includes(s.state));
  const checks = list.reduce((t, s) => t + s.checks.filter((c) => c.result !== "skip").length, 0);
  const fails = list.reduce((t, s) => t + s.checks.filter((c) => c.result === "fail").length, 0);
  const err = list.some((s) => s.state === "error");
  let verdict, cls;
  if (run.busy) (verdict = `Testing… ${checks} checks so far${fails ? `, ${fails} failed` : ""}`), (cls = "running");
  else if (err) (verdict = `Stopped early: ${checks} checks ran, ${fails} failed`), (cls = "fail");
  else if (fails) (verdict = `${fails} of ${checks} checks failed`), (cls = "fail");
  else (verdict = `All ${checks} checks passed`), (cls = "pass");
  const when = run.ended || run.started;
  $("x-verdict").className = "panel verdict " + cls;
  $("x-verdict").innerHTML = `<span class="vi">${cls === "pass" ? "✓" : cls === "fail" ? "✕" : "…"}</span><div><b>${esc(verdict)}</b>
    <small>${run.demo ? '<span class="sample">SAMPLE DATA</span> ' : ""}${esc(run.unit?.device || "")}${run.unit?.date ? ", firmware " + esc(run.unit.date) : ""} · ${esc(when.toLocaleString())}${last?.at ? " · compared with the run of " + esc(new Date(last.at).toLocaleString()) : " · no earlier run on this computer to compare with"}</small></div>`;
  let h = "";
  for (const s of list) {
    if (!s.checks.length && !s.prof.length) continue;
    const def = SUITE[s.id];
    h += `<section class="panel card xsuite" aria-labelledby="xs-${s.id}"><h3 id="xs-${s.id}">${esc(def.title)}</h3><p class="small">${esc(def.what)}</p>`;
    if (s.id === "audio") h += drawRouting(s);
    else if (s.id === "dsp") h += drawBlocks(s);
    else if (s.id === "beam" && !s.checks.every((c) => c.result === "skip")) h += drawBeam(s);
    else if (s.id === "echo") h += drawEcho(s);
    else h += `<div class="xlist">${s.checks.map((c) => row(s, c)).join("")}</div>`;
    h += `</section>`;
  }
  $("x-detail").innerHTML = h;
  void done;
}

// ---------------------------------------------------------------- report
function reportText() {
  const lines = [`Echo self-test, ${run.unit?.device || ""} firmware ${run.unit?.date || ""} ${run.unit?.time || ""}, ${run.started.toISOString()}${run.demo ? " (SAMPLE DATA)" : ""}`];
  return lines.concat(run.raw.filter((l) => !l.startsWith("ST|"))).join("\n") + "\n";
}
function saveReport() {
  if (!run) return;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([reportText()], { type: "text/plain" }));
  a.download = `echo-selftest-${run.unit?.device || "unit"}-${stamp()}.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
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
// A made-up Echo Bridge run (numbers like the bench ones of 2026-12-19),
// played line by line so the layout and the live progress can be judged.
function demoLines() {
  const L = [];
  const ins = ["cave line", "built-in mic", "headset mic", "radio", "phone"], outs = ["cave", "radio", "headset", "speaker", "phone"];
  const want = [[0, 1, 1, 1, 1], [1, 1, 0, 0, 1], [1, 1, 0, 0, 1], [1, 0, 1, 1, 1], [1, 1, 1, 1, 0]];
  L.push("ST|audio|begin|Which outputs each input reaches");
  ins.forEach((a, i) => outs.forEach((b, j) => {
    const w = want[i][j], db = w ? (j === 2 || j === 3 ? -26.1 : -20.1) : -120;
    L.push(`ST|audio|check|pass|${db.toFixed(2)}|${w ? "-32.00" : ""}|${w ? "" : "-60.00"}|dBFS|${a} > ${b}|${w ? "should reach" : "should not reach"}: ${db.toFixed(1)} dBFS`);
  }));
  L.push("ST|audio|end|0|25");
  L.push(...DEMO_DSP.trim().split("\n"));
  L.push("ST|echo|begin|Echo each canceller removes on this unit");
  L.push("ST|echo|check|pass|48.30|35.00||dB|cave line echo|echo comes back 26 dB down, canceller removes 22.3 dB: 48 dB below the send (need 35, first-run)");
  L.push("ST|echo|check|skip|||||headset echo|no headset plugged in");
  L.push("ST|echo|check|pass|21.70|15.00||dB|speaker echo (speaker -> mic A)|canceller removes 21.7 dB (need 15, first-run)");
  L.push("ST|echo|end|0|2");
  L.push("ST|beam|begin|Own speaker as an off-axis talker");
  L.push("ST|beam|check|pass|-31.40|-65.00||dBFS|mic A hears it|-31.4 dBFS (need > -65)");
  L.push("ST|beam|check|pass|-28.90|-65.00||dBFS|mic B hears it|-28.9 dBFS (need > -65)");
  L.push("ST|beam|check|pass|-2.50|-12.00|12.00|dB|mics A and B match|A is -2.5 dB from B (need within 12)");
  L.push("ST|beam|check|pass|-60.00|-60.00|-60.00|deg|beam turns to the speaker side|beam -60 deg (speaker is on mic A's side), spread 5.1 dB");
  L.push("ST|beam|end|0|4");
  return L;
}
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
ST|dsp|check|pass|-19.16||-15.00|dB|voice band filter: 100 Hz|-19.2 dB (want below -15)
ST|dsp|check|pass|-0.05|-1.00|0.50|dB|voice band filter: 1000 Hz|-0.1 dB (want -1.0 to +0.5)
ST|dsp|check|pass|-1.81|-4.00|0.50|dB|voice band filter: 3000 Hz|-1.8 dB (want -4.0 to +0.5)
ST|dsp|check|pass|-19.49||-8.00|dB|voice band filter: 6000 Hz|-19.5 dB (want below -8)
ST|dsp|check|pass|1.00|1.00|1.00|frames|modem: frame through 30 dB loss|1 frame(s) decoded, bytes match, at -54.0 dBFS
ST|dsp|check|pass|412.00||700.00|us|modem: receive time|412 us (budget 700)
ST|dsp|check|pass|96.00||250.00|us|modem: send time|96 us (budget 250)
ST|dsp|check|pass|44.00||70.00|%|audio task load: average (live)|44 % (need < 70)
ST|dsp|check|pass|49.00||85.00|%|audio task load: worst block (live)|49 % (need < 85)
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
ST|dsp|end|0|37
`;
async function startDemo() {
  if (run?.busy) return;
  last = loadLast("sample");
  $("x-results").hidden = false;
  run = { suites: {}, raw: [], started: new Date(), unit: { device: "Echo Bridge V2" }, busy: true, order: SUITES.map((s) => s.id), demo: true };
  for (const s of SUITES) run.suites[s.id] = newSuite(s.id);
  $("x-results").hidden = false;
  setButtons();
  msg($("x-msg"), "Sample results: made up, nothing was sent to a unit.", "note");
  draw();
  $("x-verdict").scrollIntoView({ behavior: "smooth", block: "start" });
  for (const l of demoLines()) {
    take(l);
    await new Promise((r) => setTimeout(r, l.includes("|begin|") ? 400 : 60));
  }
  run.busy = false;
  run.ended = new Date();
  saveLast("sample", run); // a second sample run shows the comparison marks
  setButtons();
  draw();
}

// ---------------------------------------------------------------- setup
export function initTests(hooks) {
  api = hooks;
  $("x-suites").innerHTML = SUITES.map((s) => `<div class="suite"><div><b>${esc(s.title)}</b> <small>${esc(s.time)}</small>
    <p>${esc(s.what)}</p>${s.warn ? `<p class="w">${esc(s.warn)}</p>` : ""}</div><button data-run="${s.id}">Run</button></div>`).join("");
  for (const b of document.querySelectorAll("#p-tests [data-run]"))
    b.addEventListener("click", () => start(b.dataset.run === "all" ? SUITES.map((s) => s.id) : [b.dataset.run]));
  $("x-demo").addEventListener("click", startDemo);
  $("x-save").addEventListener("click", saveReport);
  $("x-copy").addEventListener("click", copyReport);
  setButtons();
}
export function testsOnLine(line) {
  if (run?.busy && !run.demo) take(line);
}
export function testsBusy() {
  return !!run?.busy && !run.demo;
}
