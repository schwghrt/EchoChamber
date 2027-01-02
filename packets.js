// Echo Bus frames (src/telemetry/packet.h; keep the two in step).
//
//   0 STX 0xEC | 1 LEN | 2 SEQ | 3 SRC (2) | 5 DEV | 6 MSG | 7 payload | CRC (2)
// CRC-16/MCRF4XX over LEN..payload, then the message's CRC_EXTRA byte.

import { sn } from "./hwid.js";

export const STX = 0xec;
export const HEADER = 7;
export const MSG = { STATUS: 1, LOG: 2, BATTERY: 3, TEXT: 4, AUDIO: 5, HELLO: 6, RING: 7, CPU: 8, VOICE: 9, MUTE: 10, POWER: 11, LOOP: 12, SLEEP: 13, SLEEP_LOG: 14, POWER_USE: 15, POWER_TREND: 16, LINE: 17, LINE_LOG: 18, JOBS: 19, JOB_SLOW: 20, PING: 21 };
const CRC_EXTRA = { 1: 0x5a, 2: 0x3c, 3: 0xb7, 4: 0x7e, 5: 0xa5, 6: 0x6e, 7: 0x52, 8: 0x43, 9: 0x9d, 10: 0x1b, 11: 0xd2, 12: 0x68, 13: 0xe1, 14: 0x2f, 15: 0x94, 16: 0x4b, 17: 0x87, 18: 0x36, 19: 0xc9, 20: 0x71, 21: 0xae };
export const DEV = { 1: "EchoBridgeV2", 2: "EchoPhoneV2", 4: "EchoPhoneV1" };
const DEV_PREFIX = { 1: "EB", 2: "EP", 3: "DK", 4: "EP1" };
export const MSG_NAME = { 1: "status", 2: "log", 3: "battery", 4: "text", 5: "audio", 6: "hello", 7: "ring", 8: "cpu", 9: "voice", 10: "mute", 11: "power", 12: "loop", 13: "sleep", 14: "sleep log", 15: "power use", 16: "power trend", 17: "line", 18: "line log", 19: "jobs", 20: "slow job", 21: "ping" };

export function crc16(bytes, crc = 0xffff) {
  for (const b of bytes) {
    let t = (b ^ (crc & 0xff)) & 0xff;
    t = (t ^ (t << 4)) & 0xff;
    crc = ((crc >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xffff;
  }
  return crc;
}

export function fromHex(h) {
  if (!/^([0-9a-f]{2})+$/i.test(h)) return null;
  const u8 = new Uint8Array(h.length / 2);
  for (let i = 0; i < u8.length; i++) u8[i] = parseInt(h.substr(i * 2, 2), 16);
  return u8;
}
export const toHex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join("");

// Checks and splits a frame. Returns { ok, error?, seq, src, id, dev, msg, payload }.
export function parseFrame(f) {
  if (!f || f.length < HEADER + 2 || f[0] !== STX) return { ok: false, error: "not a frame" };
  const len = f[1];
  if (f.length !== HEADER + len + 2) return { ok: false, error: "wrong length" };
  const msg = f[6];
  const src = f[3] | (f[4] << 8);
  const head = { seq: f[2], src, dev: DEV[f[5]] || `dev${f[5]}`, id: `${DEV_PREFIX[f[5]] || "??"}-${src.toString(16).toUpperCase().padStart(4, "0")}`, msg, type: MSG_NAME[msg] || `msg${msg}` };
  if (!(msg in CRC_EXTRA)) return { ok: false, error: "unknown message", ...head };
  const c = crc16([CRC_EXTRA[msg]], crc16(f.subarray(1, HEADER + len)));
  if (f[HEADER + len] !== (c & 0xff) || f[HEADER + len + 1] !== c >> 8) return { ok: false, error: "CRC", ...head };
  return { ok: true, ...head, payload: f.subarray(HEADER, HEADER + len) };
}

const NA8 = -128;
const lvl = (v) => (v === NA8 ? undefined : v);
const IN_KEYS = ["cave", "hsmic", "mic", "radio", "cell"];
const OUT_KEYS = ["cave", "radio", "hs", "spk", "cell"];
const ALC_KEYS = ["cave", "hsmic", "mic", "radio"];
const ERLE_KEYS = ["spk", "line", "hs"];

// MSG_STATUS payload -> the record the monitor draws. Fields a device
// doesn't have are left out. A longer payload (newer firmware) is fine.
export function decodeStatus(p, head) {
  if (p.length < 40) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const i8 = (o) => v.getInt8(o), u8 = (o) => v.getUint8(o);
  const power = u8(13), lr = u8(14), talk = u8(15), plug = u8(16), vol = u8(17), caps = u8(39);
  const r = {
    id: head.id, dev: head.dev, seq: head.seq,
    utc: v.getUint32(0, true) || null,
    t: v.getUint32(4, true) * 1000,
    bat: {
      in: power & 1,
      pct: i8(8) < 0 ? null : i8(8),
      mv: v.getUint16(9, true),
      ma: v.getInt16(11, true) === -32768 ? null : v.getInt16(11, true),
      chg: ["battery", "usb", "charging", "full"][(power >> 1) & 3],
    },
    pwr: ["active", "quiet", "dark", "active"][(power >> 3) & 3],
    ring: ["", "in", "out", ""][(lr >> 2) & 3],
    talk: { ptt: talk & 1, hs: (talk >> 1) & 1, cave: (talk >> 2) & 1 },
    in: {}, out: {}, alc: {}, erle: {},
    vol: [vol >> 4, vol & 15],
    plug: { hs: plug & 1 },
  };
  if (caps & 4) r.line = ["unknown", "phones", "open", "shorted"][lr & 3];
  if (caps & 1) {
    r.talk.radio = (talk >> 3) & 1;
    r.plug.radio = (plug >> 1) & 1;
    r.plug.keyed = (plug >> 2) & 1;
  }
  if (caps & 2) {
    r.talk.call = (talk >> 4) & 1;
    r.plug.phone = (plug >> 3) & 1;
    r.plug.usb = (plug >> 4) & 1;
  }
  // Without the port, its level and gain mean nothing (a Phone's radio, Sam, 2026-12-31).
  const has = (k) => (k !== "radio" || caps & 1) && (k !== "cell" || caps & 2);
  IN_KEYS.forEach((k, i) => has(k) && lvl(i8(18 + i)) !== undefined && (r.in[k] = i8(18 + i)));
  OUT_KEYS.forEach((k, i) => has(k) && lvl(i8(23 + i)) !== undefined && (r.out[k] = i8(23 + i)));
  ALC_KEYS.forEach((k, i) => has(k) && i8(28 + i) !== NA8 && (r.alc[k] = i8(28 + i) / 2));
  ERLE_KEYS.forEach((k, i) => {
    const e = u8(32 + i);
    if (k === "spk" && e === 255 && !(caps & 3)) return; // a Phone has none
    if (e !== 254) r.erle[k] = e === 255 ? null : e / 2;
  });
  if (caps & 8 && u8(35) !== 0xff) r.beam = { on: u8(35) >> 7, az: (u8(35) & 7) * 45, spread: u8(36) / 10, sw: u8(37) };
  if (caps & 7) r.cpu = u8(38); // not old Echo Phone firmware
  return r;
}

// Status record -> MSG_STATUS frame (the page's sample data, and tests).
export function encodeStatus(r, seq = 0) {
  const p = new Uint8Array(40);
  const v = new DataView(p.buffer);
  const devCode = { EchoBridgeV2: 1, EchoPhoneV2: 2 }[r.dev] || 1;
  const src = parseInt((r.id || "").split("-")[1] || "0", 16);
  v.setUint32(0, r.utc || 0, true);
  v.setUint32(4, Math.floor((r.t || 0) / 1000), true);
  const b = r.bat || {};
  v.setInt8(8, b.pct ?? -1);
  v.setUint16(9, b.mv || 0, true);
  v.setInt16(11, b.ma ?? -32768, true);
  v.setUint8(13, (b.in ? 1 : 0) | (Math.max(0, ["battery", "usb", "charging", "full"].indexOf(b.chg)) << 1) | (Math.max(0, ["active", "quiet", "dark"].indexOf(r.pwr)) << 3));
  v.setUint8(14, Math.max(0, ["unknown", "phones", "open", "shorted"].indexOf(r.line)) | (Math.max(0, ["", "in", "out"].indexOf(r.ring || "")) << 2));
  const t = r.talk || {}, pl = r.plug || {};
  v.setUint8(15, (t.ptt ? 1 : 0) | (t.hs ? 2 : 0) | (t.cave ? 4 : 0) | (t.radio ? 8 : 0) | (t.call ? 16 : 0));
  v.setUint8(16, (pl.hs ? 1 : 0) | (pl.radio ? 2 : 0) | (pl.keyed ? 4 : 0) | (pl.phone ? 8 : 0) | (pl.usb ? 16 : 0));
  v.setUint8(17, ((r.vol?.[0] || 0) << 4) | ((r.vol?.[1] || 0) & 15));
  IN_KEYS.forEach((k, i) => v.setInt8(18 + i, r.in?.[k] ?? NA8));
  OUT_KEYS.forEach((k, i) => v.setInt8(23 + i, r.out?.[k] ?? NA8));
  ALC_KEYS.forEach((k, i) => v.setInt8(28 + i, r.alc?.[k] == null ? NA8 : Math.round(r.alc[k] * 2)));
  ERLE_KEYS.forEach((k, i) => v.setUint8(32 + i, !r.erle || !(k in r.erle) ? 254 : r.erle[k] == null ? 255 : Math.min(253, Math.round(r.erle[k] * 2))));
  v.setUint8(35, r.beam ? (r.beam.on ? 0x80 : 0) | ((r.beam.az / 45) & 7) : 0xff);
  v.setUint8(36, r.beam ? Math.round(r.beam.spread * 10) : 0);
  v.setUint8(37, r.beam ? Math.min(255, r.beam.sw) : 0);
  v.setUint8(38, r.cpu || 0);
  v.setUint8(39, (devCode === 2 ? 8 : 1 | 2 | 4));
  const f = new Uint8Array(HEADER + 40 + 2);
  f.set([STX, 40, seq & 255, src & 255, src >> 8, devCode, MSG.STATUS]);
  f.set(p, HEADER);
  const c = crc16([CRC_EXTRA[1]], crc16(f.subarray(1, HEADER + 40)));
  f[HEADER + 40] = c & 255;
  f[HEADER + 41] = c >> 8;
  return f;
}

// Any message: header + payload + CRC (demo data and tests).
export function encodeFrame(msg, payload, id = "EB-0000", dev = "EchoBridgeV2", seq = 0) {
  const devCode = { EchoBridgeV2: 1, EchoPhoneV2: 2, EchoPhoneV1: 4 }[dev] || 1;
  const src = parseInt((id || "").split("-")[1] || "0", 16);
  const n = payload.length;
  const f = new Uint8Array(HEADER + n + 2);
  f.set([STX, n, seq & 255, src & 255, src >> 8, devCode, msg]);
  f.set(payload, HEADER);
  const c = crc16([CRC_EXTRA[msg]], crc16(f.subarray(1, HEADER + n)));
  f[HEADER + n] = c & 255;
  f[HEADER + n + 1] = c >> 8;
  return f;
}

// MSG_LOG payload: one 64-byte entry of the unit's log (src/telemetry/elog.cpp).
export function decodeLog(p) {
  if (p.length < 64) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  let text = "";
  for (let i = 40; i < 64 && p[i]; i++) text += String.fromCharCode(p[i]);
  return {
    seq: v.getUint32(0, true),
    boot: v.getUint32(4, true),
    ms: v.getUint32(8, true),
    utc: v.getUint32(12, true) || null,
    code: v.getUint16(16, true),
    level: ["info", "warning", "error"][p[18]] || "info",
    p: [0, 1, 2, 3, 4].map((i) => v.getInt32(20 + i * 4, true)),
    text,
  };
}

// MSG_BATTERY payload (13 bytes, packet.h).
export function decodeBattery(p) {
  if (p.length < 13) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  const f = p[5];
  const ma = v.getInt16(3, true);
  const rem = v.getUint16(9, true), full = v.getUint16(11, true);
  return {
    pct: v.getInt8(0) < 0 ? undefined : v.getInt8(0),
    mv: v.getUint16(1, true) || undefined,
    ma: ma === -32768 ? undefined : ma,
    present: !!(f & 1), charging: !!(f & 2), usb: !!(f & 4), full: !!(f & 8),
    low: !!(f & 16), critical: !!(f & 32), fault: !!(f & 64), gaugeReady: !!(f & 128),
    tempC: v.getInt8(6) === NA8 ? undefined : v.getInt8(6),
    ts: p[7] === 0xff ? undefined : { zone: ["normal", "too hot/cold", "cool", "warm"][p[7] & 3], off: !!(p[7] & 4) },
    faults: p[8],
    remMah: rem === 0xffff ? undefined : rem,
    fullMah: full === 0xffff ? undefined : full,
  };
}

// MSG_AUDIO payload (15 bytes). Ports: cave, headset, local, radio, cell.
export const PORTS = ["cave", "headset", "local", "radio", "cell"];
export function decodeAudio(p) {
  if (p.length < 15) return null;
  const act = p[0] | (p[1] << 8);
  const s8 = (b) => (b > 127 ? b - 256 : b);
  const ports = PORTS.map((name, k) => ({
    name,
    in: lvl(s8(p[4 + k])),
    out: lvl(s8(p[9 + k])),
    receiving: !!(act & (1 << (2 * k))),
    sending: !!(act & (2 << (2 * k))),
  })).filter((x) => x.in !== undefined || x.out !== undefined);
  return { talk: p[2], plug: p[3], volSpk: p[14] >> 4, volHs: p[14] & 15, ports,
    // only an Echo Phone V1 says this, in steps of 2 like its volumes: undefined = not said, 0 = off
    sidetone: act & 0x8000 ? ((act >> 11) & 7) * 2 : undefined };
}

// How long a unit counts as talking after such a message, ms. They repeat it every 2 s. An Echo
// Phone V1 can't (its microphone would pick that up): it's talking until it says that it stopped,
// which it does twice (this message, then BATTERY), or for this long if both got lost.
export const talkLasts = (dev) => (dev === "EchoPhoneV1" ? 120000 : 5000);

// A V1 without a name of its own says its serial number: PH007, before 1.2.1 "Phone SN07".
export const serialName = (name) => name.replace(/^Phone SN0*(\d+)$/, (_, n) => sn("phone", n));

// MSG_HELLO payload (29 bytes).
export function decodeHello(p) {
  if (p.length < 29) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  let fw = "";
  for (let i = 5; i < 25 && p[i]; i++) fw += String.fromCharCode(p[i]);
  // Custom unit name (bytes 29-48), only from firmware since 2026-12-18.
  let label = "";
  for (let i = 29; i < 49 && i < p.length && p[i]; i++) label += String.fromCharCode(p[i]);
  return { busVer: p[0], msgs: v.getUint32(1, true) >>> 0, fw, build: v.getUint32(25, true), label: serialName(label) };
}

// One line in words for any checked frame (bus console).
// MSG_CPU (USB only): core and task load, loads in 0.5 % steps, 255 = none.
export function decodeCpu(p) {
  if (p.length < 8) return null;
  const pct = (b) => (b === 255 ? null : b / 2);
  const r = { perTask: !!(p[0] & 1), cores: [pct(p[1]), pct(p[2])], audioAvg: pct(p[3]), audioWorst: pct(p[4]), windowMs: p[5] | (p[6] << 8), tasks: [] };
  for (let i = 0, o = 8; i < p[7] && o + 14 <= p.length; i++, o += 14) {
    let name = "";
    for (let k = 0; k < 10 && p[o + k]; k++) name += String.fromCharCode(p[o + k]);
    r.tasks.push({ name, load: p[o + 10] / 2, core: p[o + 11] === 255 ? null : p[o + 11], stack: p[o + 12] | (p[o + 13] << 8) });
  }
  return r;
}
export function encodeCpu(c) {
  const n = c.tasks.length, p = new Uint8Array(8 + 14 * n);
  const h = (v) => (v == null ? 255 : Math.max(0, Math.min(200, Math.round(v * 2))));
  p.set([c.perTask ? 1 : 0, h(c.cores[0]), h(c.cores[1]), h(c.audioAvg), h(c.audioWorst), c.windowMs & 255, c.windowMs >> 8, n]);
  c.tasks.forEach((t, i) => {
    const o = 8 + 14 * i;
    for (let k = 0; k < Math.min(10, t.name.length); k++) p[o + k] = t.name.charCodeAt(k);
    p[o + 10] = h(t.load);
    p[o + 11] = t.core == null ? 255 : t.core;
    p[o + 12] = t.stack & 255;
    p[o + 13] = (t.stack >> 8) & 255;
  });
  return p;
}

// MSG_POWER (USB only, Echo Bridge): the power state, why, and what's next.
export const POWER_STATES = ["awake", "quiet", "ready", "asleep", "listening"];
export function decodePower(p) {
  if (p.length < 44) return null;
  const text = (o) => {
    let s = "";
    for (let i = o; i < o + 20 && p[i]; i++) s += String.fromCharCode(p[i]);
    return s === "-" ? "" : s;
  };
  const next = p[2] | (p[3] << 8);
  return {
    state: POWER_STATES[p[0]] || "awake",
    onBattery: !!(p[1] & 1), standbyOn: !!(p[1] & 2), sleepOnUsb: !!(p[1] & 4), dark: !!(p[1] & 8), cable: !!(p[1] & 16),
    nextS: next === 0xffff ? null : next / 10,
    why: text(4), woke: text(24),
  };
}
export function encodePower(r) {
  const p = new Uint8Array(44);
  const next = r.nextS == null ? 0xffff : Math.round(r.nextS * 10);
  p.set([POWER_STATES.indexOf(r.state), (r.onBattery ? 1 : 0) | (r.standbyOn ? 2 : 0) | (r.sleepOnUsb ? 4 : 0) | (r.dark ? 8 : 0) | (r.cable ? 16 : 0), next & 255, next >> 8]);
  [r.why || "-", r.woke || "-"].forEach((s, k) => [...s].slice(0, 19).forEach((c, i) => (p[4 + 20 * k + i] = c.charCodeAt(0))));
  return p;
}

// MSG_SLEEP (USB only, Echo Bridge, `mon sleep on`): everything that can keep it
// awake or wake it. Bits in the order of powerstate::Cond (src/app/power_state.h)
// and of WAKE_PINS (src/app/app.cpp). A newer unit may add bits at the end.
const CONDS = [
  "talking", "call", "loopback", "ringAlert", "ringingOut", "ringingIn", "ringSending", "phoneIn", "promptWaiting",
  "promptPlaying", "lineCheck", "sendingData", "radioKeyed", "standbyOff", "onUsb", "typed", "stuck",
];
const WAKE_PINS = ["radioVoice", "caveVoice", "button", "ring", "phone", "charger"];
const text20 = (p, o) => {
  let s = "";
  for (let i = o; i < o + 20 && p[i]; i++) s += String.fromCharCode(p[i]);
  return s === "-" ? "" : s;
};
const NEVER = 0xffffffff;
export function decodeSleep(p) {
  if (p.length < 81) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength), u32 = (o) => v.getUint32(o, true), u16 = (o) => v.getUint16(o, true);
  const bits = (names, x) => Object.fromEntries(names.map((k, i) => [k, !!((x >>> i) & 1)]));
  const ago = (o) => (u32(o) === NEVER ? null : u32(o));
  return {
    nowMs: u32(0),
    now: { ...bits(CONDS, u32(4)), pin: bits(WAKE_PINS, p[12]) },
    seen: { ...bits(CONDS, u32(8)), pin: bits(WAKE_PINS, p[13]) },
    unusedMs: u32(14), soundMs: ago(18), noteMs: ago(22), waitMs: u32(26),
    quietMs: u16(30) * 100, sleepMs: p.length < 86 ? u16(32) * 100 : u32(81), vadDb: v.getInt8(34),
    noteWhy: text20(p, 35), held: text20(p, 55),
    pulses: u32(75), stuck: u16(79),
    fast: p.length < 86 ? null : !!(p[85] & 1), // null: firmware without settable times
    withPhone: p.length >= 86 && !!(p[85] & 2),
  };
}
export function encodeSleep(r) {
  const p = new Uint8Array(86), v = new DataView(p.buffer);
  const mask = (names, o = {}) => names.reduce((a, k, i) => (o[k] ? a | (1 << i) : a), 0) >>> 0;
  const put = (s, o) => [...(s || "-")].slice(0, 19).forEach((c, i) => (p[o + i] = c.charCodeAt(0)));
  [r.nowMs, mask(CONDS, r.now), mask(CONDS, r.seen || r.now)].forEach((x, i) => v.setUint32(4 * i, x, true));
  p[12] = mask(WAKE_PINS, r.now.pin);
  p[13] = mask(WAKE_PINS, (r.seen || r.now).pin);
  [r.unusedMs, r.soundMs ?? NEVER, r.noteMs ?? NEVER, r.waitMs || 0].forEach((x, i) => v.setUint32(14 + 4 * i, x, true));
  v.setUint16(30, r.quietMs / 100, true);
  v.setUint16(32, Math.min(65535, r.sleepMs / 100), true);
  v.setInt8(34, r.vadDb);
  put(r.noteWhy, 35);
  put(r.held, 55);
  v.setUint32(75, r.pulses || 0, true);
  v.setUint16(79, r.stuck || 0, true);
  v.setUint32(81, r.sleepMs, true);
  p[85] = (r.fast ? 1 : 0) | (r.withPhone ? 2 : 0);
  return p;
}
// MSG_POWER_USE and MSG_POWER_TREND (USB only, Echo Bridge, `mon power on`): a
// stretch on battery. Layout: src/telemetry/packet.h, written by
// src/power/power_log.h. Activities in the order of powerlog::Use; a newer unit
// may add some at the end.
export const POWER_USES = ["asleep", "quiet", "awake", "talking", "radio", "call", "ringOut", "ringIn"];
const known16 = (x) => (x === 0xffff ? null : x);
export function decodePowerUse(p) {
  if (p.length < 38 || p.length < 38 + 10 * p[37]) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength), u32 = (o) => v.getUint32(o, true), u16 = (o) => v.getUint16(o, true);
  const pct = (o) => (v.getInt8(o) < 0 ? null : v.getInt8(o)), ma = v.getInt16(6, true);
  return {
    n: u32(0), live: !!(p[4] & 1), cable: !!(p[4] & 2), old: !!(p[4] & 4), now: POWER_USES[p[5]] || "awake", ma: ma === -32768 ? null : ma,
    utc: u32(8), ms: u32(12), uAh: u32(16), slotMs: u32(20),
    startMv: known16(u16(24)), mv: known16(u16(26)), startMah: known16(u16(28)), mah: known16(u16(30)), fullMah: known16(u16(32)),
    startPct: pct(34), pct: pct(35), points: p[36],
    uses: POWER_USES.slice(0, p[37]).map((use, i) => {
      const o = 38 + 10 * i, avg = known16(u16(o + 4));
      return { use, ms: u32(o), avg: avg == null ? null : avg / 10, lo: u16(o + 6), hi: u16(o + 8) };
    }),
  };
}
export function encodePowerUse(r) {
  const p = new Uint8Array(38 + 10 * r.uses.length), v = new DataView(p.buffer);
  v.setUint32(0, r.n, true);
  p.set([(r.live ? 1 : 0) | (r.cable ? 2 : 0) | (r.old ? 4 : 0), Math.max(0, POWER_USES.indexOf(r.now))], 4);
  v.setInt16(6, r.ma ?? -32768, true);
  [r.utc || 0, r.ms, r.uAh, r.slotMs].forEach((x, i) => v.setUint32(8 + 4 * i, x, true));
  [r.startMv, r.mv, r.startMah, r.mah, r.fullMah].forEach((x, i) => v.setUint16(24 + 2 * i, x ?? 0xffff, true));
  v.setInt8(34, r.startPct ?? -1);
  v.setInt8(35, r.pct ?? -1);
  p.set([r.points, r.uses.length], 36);
  r.uses.forEach((u, i) => {
    const o = 38 + 10 * i;
    v.setUint32(o, u.ms, true);
    [u.avg == null ? 0xffff : Math.round(u.avg * 10), u.lo, u.hi].forEach((x, k) => v.setUint16(o + 4 + 2 * k, x, true));
  });
  return p;
}
export function decodePowerTrend(p) {
  if (p.length < 10 || p.length < 10 + 6 * p[9]) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  return {
    n: v.getUint32(0, true), slotMs: v.getUint32(4, true), from: p[8],
    pts: Array.from({ length: p[9] }, (_, i) => {
      const o = 10 + 6 * i;
      return { avg: v.getUint16(o, true) / 10, hi: v.getUint16(o + 2, true), pct: v.getInt8(o + 4) < 0 ? null : v.getInt8(o + 4), uses: p[o + 5] };
    }),
  };
}
export function encodePowerTrend(t) {
  const p = new Uint8Array(10 + 6 * t.pts.length), v = new DataView(p.buffer);
  v.setUint32(0, t.n, true);
  v.setUint32(4, t.slotMs, true);
  p.set([t.from, t.pts.length], 8);
  t.pts.forEach((q, i) => {
    v.setUint16(10 + 6 * i, Math.round(q.avg * 10), true);
    v.setUint16(12 + 6 * i, q.hi, true);
    v.setInt8(14 + 6 * i, q.pct ?? -1);
    p[15 + 6 * i] = q.uses;
  });
  return p;
}

// MSG_SLEEP_LOG: one sleep, or one row of failed tries. An entry comes again
// when it changes; same n = the same entry.
const SLEEP_KIND = ["failed", "asleep", "woke"], SLEEP_VOICE = ["", "checking", "false", "real", "cut"];
export function decodeSleepLog(p) {
  if (p.length < 65) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  return {
    n: v.getUint32(0, true), atMs: v.getUint32(4, true), ms: v.getUint32(8, true), times: v.getUint16(12, true),
    kind: SLEEP_KIND[p[14]] || "woke", voice: SLEEP_VOICE[p[15]] || "", pct: p[16], starts: p[17],
    before: lvl(v.getInt8(18)), after: lvl(v.getInt8(19)), why: text20(p, 20), then: text20(p, 40),
    old: !!p[60], utc: v.getUint32(61, true),
  };
}
export function encodeSleepLog(e) {
  const p = new Uint8Array(65), v = new DataView(p.buffer);
  v.setUint32(0, e.n, true);
  v.setUint32(4, e.atMs, true);
  v.setUint32(8, e.ms || 0, true);
  v.setUint16(12, e.times || 1, true);
  p.set([SLEEP_KIND.indexOf(e.kind), SLEEP_VOICE.indexOf(e.voice || ""), e.pct || 0, e.starts || 0], 14);
  v.setInt8(18, e.before ?? NA8);
  v.setInt8(19, e.after ?? NA8);
  [e.why, e.then].forEach((s, k) => [...(s || "")].slice(0, 19).forEach((c, i) => (p[20 + 20 * k + i] = c.charCodeAt(0))));
  p[60] = e.old ? 1 : 0;
  v.setUint32(61, e.utc || 0, true);
  return p;
}

// Payloads that are just a row of figures: [name, type]. "db" and "ms10" are in
// steps of 0.1 (null = none), "t" is a uint16 with 0xFFFF = none, "s20" is text.
const SIZE = { u8: 1, u16: 2, t: 2, i16: 2, db: 2, ms10: 2, u24: 3, u32: 4, s20: 20 };
const sizeOf = (spec) => spec.reduce((a, [, t]) => a + SIZE[t], 0);
function unpack(spec, p, at = 0) {
  if (p.length < at + sizeOf(spec)) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength), r = {};
  for (const [k, t] of spec) {
    const x = t === "s20" ? text20(p, at) : t === "u8" ? p[at] : t === "u32" ? v.getUint32(at, true) : t === "u24" ? v.getUint32(at - 1, true) >>> 8 : t === "i16" || t === "db" ? v.getInt16(at, true) : v.getUint16(at, true);
    r[k] = t === "db" ? (x === -32768 ? null : x / 10) : t === "ms10" ? (x === 0xffff ? null : x / 10) : t === "t" ? (x === 0xffff ? null : x) : x;
    at += SIZE[t];
  }
  return r;
}
function pack(spec, r) {
  const p = new Uint8Array(sizeOf(spec));
  let at = 0;
  for (const [k, t] of spec) {
    const x = r[k];
    if (t === "s20") [...(x || "")].slice(0, 19).forEach((c, i) => (p[at + i] = c.charCodeAt(0)));
    else {
      let n = t === "db" ? (x == null ? 0x8000 : Math.round(x * 10)) : t === "ms10" ? (x == null ? 0xffff : Math.round(x * 10)) : t === "t" ? x ?? 0xffff : Math.round(x || 0);
      for (let i = 0; i < SIZE[t]; i++, n = Math.floor(n / 256)) p[at + i] = n & 255;
    }
    at += SIZE[t];
  }
  return p;
}
const join = (...parts) => Uint8Array.from(parts.flatMap((x) => [...x]));

// MSG_LINE and MSG_LINE_LOG (USB only, Echo Bridge, `mon line on`): the cave line.
// Layout: src/telemetry/packet.h. The lists are in the order of the enums in
// src/line/line_log.h; a newer unit may add some at the end.
const LINE = [
  ["nowMs", "u32"], ["line", "u8"], ["step", "u8"], ["nextWhy", "u8"], ["wait", "u8"], ["nextMs", "u32"], ["sinceMs", "u32"],
  ["threshold", "db"], ["shortBelow", "db"], ["echo", "db"], ["low", "db"], ["delayMs", "ms10"], ["removed", "db"], ["seesEcho", "db"],
  ["ring", "u8"], ["ringIn", "u8"], ["data", "u8"], ["band", "db"],
  ["sent", "u32"], ["cameBack", "u32"], ["heard", "u32"], ["broken", "u32"], ["starts", "u32"], ["statusS", "u16"], ["batteryS", "u16"], ["helloS", "u16"], ["how", "u8"],
];
const LINE_STATES = ["unknown", "phones", "open", "shorted"];
const LINE_WHY = ["boot", "ringOut", "noAnswer", "disagree", "retry", "again", "routine", "asked", "ring", "voice"];
const LINE_RESULTS = ["unknown", "phones", "open", "shorted", "noEcho", "disturbed"];
const RING_ENDS = ["goingOn", "letGo", "timeUp", "cancelled", "quiet", "answered", "rangOut", "neverCame", "restart"];
const LINE_LOG = [
  [["ms", "u32"], ["times", "u16"], ["why", "u8"], ["result", "u8"], ["echo", "db"], ["lo", "db"], ["hi", "db"], ["low", "db"], ["delayMs", "ms10"]],
  [["flags", "u8"], ["end", "u8"], ["t0", "t"], ["t1", "t"], ["t2", "t"], ["t3", "t"], ["t4", "t"], ["t5", "t"], ["pulses", "u16"], ["hz10", "u16"]],
  [["way", "u8"], ["msg", "u8"], ["dev", "u8"], ["src", "u16"], ["seq", "u8"], ["len", "u8"], ["arg", "u16"], ["level", "db"], ["margin", "db"]],
];
const LINE_KINDS = ["check", "ring", "data"], WAYS = ["sent", "received", "broken"];
const LOG_HEAD = [["kind", "u8"], ["n", "u32"], ["at", "u32"], ["old", "u8"]];
const bitsOf = (names, x) => Object.fromEntries(names.map((k, i) => [k, !!((x >> i) & 1)]));
const maskOf = (names, o = {}) => names.reduce((a, k, i) => (o[k] ? a | (1 << i) : a), 0);
const WAIT_BITS = ["asleep", "inUse", "justSent"], RINGIN_BITS = ["heard", "expected", "sound", "latch"], DATA_BITS = ["sending", "auto", "busy", "muted", "lineOn"];
export function decodeLine(p) {
  const r = unpack(LINE, p);
  return r && {
    ...r, line: LINE_STATES[r.line] || "unknown", nextWhy: LINE_WHY[r.nextWhy] || "", sinceMs: r.sinceMs === NEVER ? null : r.sinceMs,
    wait: bitsOf(WAIT_BITS, r.wait), ringIn: bitsOf(RINGIN_BITS, r.ringIn), data: bitsOf(DATA_BITS, r.data),
  };
}
export const encodeLine = (r) => pack(LINE, {
  ...r, line: LINE_STATES.indexOf(r.line), nextWhy: LINE_WHY.indexOf(r.nextWhy), sinceMs: r.sinceMs ?? NEVER,
  wait: maskOf(WAIT_BITS, r.wait), ringIn: maskOf(RINGIN_BITS, r.ringIn), data: maskOf(DATA_BITS, r.data),
});
export function decodeLineLog(p) {
  const h = unpack(LOG_HEAD, p), spec = h && LINE_LOG[h.kind], r = spec && unpack(spec, p, sizeOf(LOG_HEAD));
  if (!r) return null;
  const e = { ...h, ...r, kind: LINE_KINDS[h.kind], old: !!h.old };
  if (e.kind === "check") return { ...e, why: LINE_WHY[r.why] || "", result: LINE_RESULTS[r.result] || "unknown" };
  if (e.kind === "ring") return { ...e, in: !!(r.flags & 1), test: !!(r.flags & 2), end: RING_ENDS[r.end] || "quiet", t: [r.t0, r.t1, r.t2, r.t3, r.t4, r.t5], hz: r.hz10 / 10 };
  return { ...e, way: WAYS[r.way] || "broken", id: `${DEV_PREFIX[r.dev] || "??"}-${r.src.toString(16).toUpperCase().padStart(4, "0")}`, type: MSG_NAME[r.msg] || `msg${r.msg}` };
}
export function encodeLineLog(e) {
  const k = LINE_KINDS.indexOf(e.kind), r = { ...e };
  if (k === 0) (r.why = LINE_WHY.indexOf(e.why)), (r.result = LINE_RESULTS.indexOf(e.result));
  if (k === 1) (r.flags = (e.in ? 1 : 0) | (e.test ? 2 : 0)), (r.end = RING_ENDS.indexOf(e.end)), (r.hz10 = (e.hz || 0) * 10), e.t.forEach((x, i) => (r["t" + i] = x));
  if (k === 2) r.way = WAYS.indexOf(e.way);
  return join(pack(LOG_HEAD, { kind: k, n: e.n, at: e.at, old: e.old ? 1 : 0 }), pack(LINE_LOG[k], r));
}

// MSG_JOBS and MSG_JOB_SLOW (USB only, Echo Bridge, `mon jobs on`): the main loop's
// jobs, in the order of loopwatch::Job (src/app/loop_watch.h).
export const JOBS = ["buttons", "ring", "app", "factory", "update", "monitor", "lineData", "sidetone", "log", "battery", "powerButton", "leds", "call", "probes", "console", "speech"];
const JOBS_HEAD = [["nowMs", "u32"], ["windowMs", "u16"], ["laps", "u16"], ["longestLap", "u32"], ["sleptMs", "u16"], ["worstLap", "u32"], ["worstLapAt", "u32"], ["slow", "u16"], ["slowMs", "u8"], ["n", "u8"]];
const JOB = [["us", "u16"], ["longest", "u16"], ["worst", "u24"], ["doing", "u8"], ["arg", "i16"], ["lastS", "t"]];
const JOBS_TAIL = [["shortestLap", "u24"], ["speeds", "u8"], ["why", "u8"]]; // newer firmware
// Why the processor runs at its speed, as ClockWhy in src/app/clock_why.h. New ones at the end.
export const CLOCK_WHY = ["", "listening", "awake", "talking", "call", "lineCheck", "ring", "prompt", "warning", "test", "page", "radio", "catchingUp", "sending", "phone", "setting", "tooSlow", "justUsed"];
const JOB_SLOW = [["n", "u32"], ["atMs", "u32"], ["us", "u32"], ["job", "u8"], ["note", "s20"]];
export function decodeJobs(p) {
  const r = unpack(JOBS_HEAD, p);
  if (!r) return null;
  r.jobs = Array.from({ length: r.n }, (_, i) => {
    const j = unpack(JOB, p, sizeOf(JOBS_HEAD) + i * sizeOf(JOB));
    return j && { ...j, job: JOBS[i] || `job ${i + 1}`, us: j.us * 16, longest: j.longest * 16, doing: j.doing & 0x7f, over: !!(j.doing & 0x80) };
  });
  if (r.jobs.includes(null)) return null;
  // Each job's part of the longest lap; older firmware doesn't send it.
  const at = sizeOf(JOBS_HEAD) + r.n * sizeOf(JOB);
  if (p.length >= at + 2 * r.n) r.jobs.forEach((j, i) => (j.inLongest = (p[at + 2 * i] | (p[at + 2 * i + 1] << 8)) * 16));
  const tail = unpack(JOBS_TAIL, p, at + 2 * r.n);
  if (tail) (r.shortestLap = tail.shortestLap), (r.mhz = (tail.speeds & 15) * 20), (r.mhzTop = (tail.speeds >> 4) * 20), (r.mhzWhy = CLOCK_WHY[tail.why] || "");
  return r;
}
export const encodeJobs = (r) => join(pack(JOBS_HEAD, { ...r, n: r.jobs.length }), ...r.jobs.map((j) => pack(JOB, { ...j, us: j.us / 16, longest: j.longest / 16, doing: (j.doing || 0) | (j.over ? 0x80 : 0) })), ...r.jobs.map((j) => pack([["x", "u16"]], { x: (j.inLongest || 0) / 16 })), ...(r.mhz ? [pack(JOBS_TAIL, { shortestLap: r.shortestLap, speeds: (r.mhz / 20) | ((r.mhzTop / 20) << 4), why: CLOCK_WHY.indexOf(r.mhzWhy || "") })] : []));
export function decodeJobSlow(p) {
  const r = unpack(JOB_SLOW, p);
  return r && { ...r, job: JOBS[r.job] || `job ${r.job + 1}` };
}
export const encodeJobSlow = (r) => pack(JOB_SLOW, { ...r, job: JOBS.indexOf(r.job) });

export function describeFrame(h) {
  const p = h.payload;
  if (h.msg === MSG.TEXT) return `"${String.fromCharCode(...p)}"`;
  if (h.msg === MSG.BATTERY) {
    const b = decodeBattery(p);
    if (!b) return "battery (too short)";
    // - = it can't measure that, like most of it on an Echo Phone V1.
    const bits = [b.present ? "cell" : "NO CELL", b.charging && "charging", b.usb && "USB", b.full && "full", b.fault && `FAULTS 0x${b.faults.toString(16)}`].filter(Boolean);
    return `${b.pct ?? "-"} %, ${b.mv ?? "-"} mV, ${b.ma ?? "-"} mA, ${b.tempC ?? "-"} °C, ${b.remMah ?? "-"}/${b.fullMah || "-"} mAh, ${bits.join(", ")}`;
  }
  if (h.msg === MSG.AUDIO) {
    const a = decodeAudio(p);
    if (!a) return "audio (too short)";
    if (!a.ports.length) return `${a.talk & 3 ? `talking${a.talk & 2 ? " on the headset" : ""}` : "not talking"}  vol ${a.volSpk}/${a.volHs}${a.sidetone == null ? "" : `, sidetone ${a.sidetone || "off"}`}`; // an Echo Phone V1
    return a.ports.map((x) => `${x.name} ${x.receiving ? "◀" : ""}${x.in ?? "–"}/${x.out ?? "–"}${x.sending ? "▶" : ""}`).join("  ") + `  vol ${a.volSpk}/${a.volHs}`;
  }
  if (h.msg === MSG.HELLO) {
    const x = decodeHello(p);
    return x ? `${x.label ? `"${x.label}", ` : ""}firmware ${x.fw}, ${h.dev === "EchoPhoneV1" ? "" : `built ${x.build}, `}bus v${x.busVer}` : "hello (too short)";
  }
  if (h.msg === MSG.CPU) {
    const c = decodeCpu(p);
    if (!c) return "cpu (too short)";
    const f = (v) => (v == null ? "?" : v.toFixed(0) + " %");
    return `core 0 ${f(c.cores[0])}, core 1 ${f(c.cores[1])}, audio ${f(c.audioAvg)} (worst ${f(c.audioWorst)})` + (c.tasks.length ? "; " + c.tasks.slice(0, 5).map((t) => `${t.name} ${t.load.toFixed(1)}`).join(", ") : "");
  }
  if (h.msg === MSG.POWER) {
    const w = decodePower(p);
    if (!w) return "power (too short)";
    return `${w.state}${w.why ? ` (${w.why})` : ""}${w.nextS == null ? "" : `, next in ${w.nextS.toFixed(1)} s`}`;
  }
  if (h.msg === MSG.POWER_USE) {
    const r = decodePowerUse(p);
    return r ? `run ${r.n}: ${(r.uAh / 1000).toFixed(1)} mAh in ${(r.ms / 60000).toFixed(0)} min${r.live ? `, now ${r.ma ?? "-"} mA` : ""}` : "power use (too short)";
  }
  if (h.msg === MSG.SLEEP_LOG) {
    const e = decodeSleepLog(p);
    if (!e) return "sleep log (too short)";
    return e.kind === "asleep" ? `sleep ${e.n}: asleep` : `sleep ${e.n}: ${e.kind === "failed" ? `${e.times} failed ${e.times === 1 ? "try" : "tries"}` : `woke after ${(e.ms / 1000).toFixed(0)} s`}, ${e.why}${e.voice ? `, voice ${e.voice}` : ""}`;
  }
  if (h.msg === MSG.PING) return `who's there?${p.length >= 2 ? ` ${p.length >> 1} heard already` : ""}`;
  if (h.msg === 7) {
    const ms = p[0] | (p[1] << 8);
    return p.length < 2 ? "ring (too short)" : ms ? `ring coming, up to ${ms} ms` : "rang, it's over";
  }
  return `${p.length} bytes`;
}

// MSG_VOICE (speech-to-text audio, USB only, as "VOX <base64 frame>"):
// 10-byte head, then IMA ADPCM codes, 2 a byte, first sample in the low
// nibble. Each frame carries the coder state, so it decodes on its own.
const ADPCM_STEP = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const ADPCM_IDX = [-1, -1, -1, -1, 2, 4, 6, 8];
export function decodeVoice(p) {
  if (p.length < 10) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  let pred = v.getInt16(6, true), idx = Math.min(88, p[8]);
  const n = (p.length - 10) * 2, pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const code = (p[10 + (i >> 1)] >> ((i & 1) * 4)) & 15;
    const step = ADPCM_STEP[idx];
    let dq = step >> 3;
    if (code & 4) dq += step;
    if (code & 2) dq += step >> 1;
    if (code & 1) dq += step >> 2;
    pred = Math.max(-32768, Math.min(32767, pred + (code & 8 ? -dq : dq)));
    idx = Math.max(0, Math.min(88, idx + ADPCM_IDX[code & 7]));
    pcm[i] = pred / 32768;
  }
  return { start: !!(p[0] & 1), end: !!(p[0] & 2), gap: !!(p[0] & 4), sources: p[1], index: v.getUint32(2, true), rate: p[9] === 1 ? 8000 : 8000, pcm };
}
export function fromBase64(b) {
  try {
    const s = atob(b), u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  } catch {
    return null;
  }
}

// MSG_LOOP: what every step of the audio loop is doing (Audio tab, USB only).
// Same lists, same order as src/audio/loop_report.h; written by
// loopReportPayload(). A newer unit may send more at the end of each list.
// null = its step is gone; the place stays, for older units.
const LOOP_FLAGS = [
  "readFailed", "dataOut", "garbage", "micARead", "micBRead", "tapRead", "radioBassCut",
  "inUse", "settling", "lineCheck", "neighbourNoise", "caveVoice", null, null, null, "ringOut", "ringIn",
  "headsetIn", "radioIn", "ptt", "call", "headsetMicOpen", "builtInOpen", "testTone", "lineOnCore0", "loopback",
  "squealWatch", "beamOn", "beamSteering",
  "lineOn", "lineEcho", "lineLearning", "lineTalker", "lineProbing",
  "headsetOn", "headsetEcho", "headsetLearning", "headsetTalker", "headsetProbing",
  "speakerOn", "speakerEcho", "speakerLearning", "speakerTalker",
  "core0Late", "caveMuted",
  "selfTest", "levellersOn", "caveHold", "caveGateOn", "caveGateOpen", "echoDecides", "echoFloorOn", "noPhones",
  "micOpen", "speakerMuted", "prompt", "promptLocal",
  "radioReceiving", "radioSending", "radioKeyed", "radioBreak", "radioTones",
  "howlOn", "caveNotch", "micNotch", "caveSendLevel", "radioSendLevel", "voiceBand", "speakerBassCut", "headsetBassCut",
  "limitCave", "limitRadio", "limitHeadset", "limitSpeaker", "limitPhone",
  "voiceTap",
  "sidetone", "phoneTone", "testNoise", "overLimit", "cancellersHold",
  "headsetRead", "radioRead",
  null,
  "quietListen",
];
const LOOP_LEVELS = [
  "caveRaw", "caveIn", "caveClean", "caveMix", "headsetRaw", "headsetClean", "micA", "micB", "speakerTap", "beam", "builtInClean",
  "micMix", "radioRaw", "radioCut", "radioMix", "phoneIn", "promptMix", "caveSum", "radioSum",
  "caveOut", "radioOut", "headsetOut", "speakerOut", "phoneOut", "activity", "gateThreshold", "echoFloor",
  "caveNoise", "activityThreshold", "radioThreshold",
];
const LOOP_GAINS = [
  "caveGate", "keyedLevel", "speaker", "speakerMute", "headset", "sidetone",
  "limitCave", "limitRadio", "limitHeadset", "limitSpeaker", "limitPhone", null,
  "caveLevel", "headsetMicLevel", "builtInLevel", "radioLevel", "caveSendLevel", "radioSendLevel",
  null,
];
export const LOOP_PARTS = [
  "peaks", "resampleIn", "dataIn", "ready", "squeal", "beam", "lineCanceller", "headsetCanceller", "speakerAndWait",
  "mixSetup", "mixLoop", "outputs", "resampleOut",
];
// The fixed gains, on the Audio paths tab.
const LOOP_FIXED = ["headsetMic", "builtInMics", "speaker", "prompts", "radioSend", "phoneToCave", "toPhone"];
const LOOP_COUNTS = [
  "readErrors", "rxRestarts", "clockRebuilds", "garbage", "overLimit", "core0Late", "radioTimeouts", "sidetoneSqueals",
  "lineRestores", "headsetRestores", "speakerRestarts", "beamSwitches", "dataFrames", "dataBad",
];

// -> { block, blocks, now(flag), seen(flag), level, gain, line, headset, speaker, ... }
// Levels in dBFS, -Infinity = silence, null = not measured (that step didn't
// run). Gains in dB, null = not in use.
export function decodeLoop(p) {
  if (p.length < 100) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  let o = 0;
  const u8 = () => v.getUint8(o++), i8 = () => v.getInt8(o++), u16 = () => ((o += 2), v.getUint16(o - 2, true));
  const levelDb = () => ((b) => (b === 255 ? null : b === 254 ? -Infinity : -b / 2))(u8());
  const gainDb = () => ((b) => (b === -128 ? null : b / 2))(i8());
  const bits = (at) => {
    const r = {};
    LOOP_FLAGS.forEach((k, i) => k && (r[k] = !!((p[at + (i >> 3)] >> (i & 7)) & 1)));
    return r;
  };
  const list = (names, read) => {
    const r = {}, n = u8();
    for (let i = 0; i < n; i++) {
      const x = read();
      if (names[i]) r[names[i]] = x;
    }
    return r;
  };
  const r = { block: v.getUint32(0, true), blocks: p[4], now: bits(5), seen: bits(17) };
  o = 29;
  r.level = list(LOOP_LEVELS, levelDb);
  r.gain = list(LOOP_GAINS, gainDb);
  const canceller = () => ({ removed: gainDb(), echo: gainDb(), delayMs: u8(), load: u8() / 2 });
  r.line = canceller();
  r.headset = canceller();
  r.speaker = canceller();
  r.echoLeft = gainDb();
  r.beam = { angle: i8(), spread: u8() / 10, match: gainDb() };
  o += 3; // free
  r.notchHz = { cave: u16(), mic: u16() };
  r.toneShare = gainDb();
  r.time = { longest: u16(), mhz: u16(), avg: u8() / 2, worst: u8() };
  for (const k of ["read", "busWrite", "speakerWrite"]) r.time[k] = { avg: u16(), max: u16() };
  r.time.parts = list(LOOP_PARTS, u16);
  r.count = {};
  for (const k of LOOP_COUNTS) r.count[k] = u16();
  r.dataBand = levelDb();
  // Quiet mode's buffer (src/audio/quiet_buffer.h). null = firmware without it.
  r.buffer = o + 2 <= p.length ? { late: [null, "cave", "radio"][u8()] ?? null, ms: u8() * 10 } : null;
  // How late the radio is heard, so its gate opens in time. null = firmware without it.
  r.radioEarly = o + 1 <= p.length ? u8() : null;
  // null = firmware that doesn't report them.
  r.fixed = o + 1 <= p.length ? list(LOOP_FIXED, gainDb) : null;
  // How far the squeal watch has the sidetone down, dB. Infinity = off until the headset is plugged in again.
  r.sidetoneCut = o + 1 <= p.length ? ((b) => (b === 255 ? Infinity : b))(u8()) : null;
  // Why it runs at time.mhz. "" = firmware that doesn't say.
  r.mhzWhy = o + 1 <= p.length ? CLOCK_WHY[u8()] || "" : "";
  return r;
}
