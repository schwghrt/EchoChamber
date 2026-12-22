// Echo Bus frames (src/telemetry/packet.h; keep the two in step).
//
//   0 STX 0xEC | 1 LEN | 2 SEQ | 3 SRC (2) | 5 DEV | 6 MSG | 7 payload | CRC (2)
// CRC-16/MCRF4XX over LEN..payload, then the message's CRC_EXTRA byte.

export const STX = 0xec;
export const HEADER = 7;
export const MSG = { STATUS: 1, LOG: 2, BATTERY: 3, TEXT: 4, AUDIO: 5, HELLO: 6, RING: 7, CPU: 8, VOICE: 9 };
const CRC_EXTRA = { 1: 0x5a, 2: 0x3c, 3: 0xb7, 4: 0x7e, 5: 0xa5, 6: 0x6e, 7: 0x52, 8: 0x43, 9: 0x9d };
export const DEV = { 1: "EchoBridgeV2", 2: "EchoPhoneV2", 3: "devkit" };
const DEV_PREFIX = { 1: "EB", 2: "EP", 3: "DK" };
export const MSG_NAME = { 1: "status", 2: "log", 3: "battery", 4: "text", 5: "audio", 6: "hello", 7: "ring", 8: "cpu", 9: "voice" };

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
  IN_KEYS.forEach((k, i) => lvl(i8(18 + i)) !== undefined && (r.in[k] = i8(18 + i)));
  OUT_KEYS.forEach((k, i) => lvl(i8(23 + i)) !== undefined && (r.out[k] = i8(23 + i)));
  ALC_KEYS.forEach((k, i) => i8(28 + i) !== NA8 && (r.alc[k] = i8(28 + i) / 2));
  ERLE_KEYS.forEach((k, i) => {
    const e = u8(32 + i);
    if (e !== 254) r.erle[k] = e === 255 ? null : e / 2;
  });
  if (caps & 8 && u8(35) !== 0xff) r.beam = { on: u8(35) >> 7, az: (u8(35) & 7) * 45, spread: u8(36) / 10, sw: u8(37) };
  if (caps & 3) r.cpu = u8(38); // Echo Bridge only
  return r;
}

// Status record -> MSG_STATUS frame (the page's sample data, and tests).
export function encodeStatus(r, seq = 0) {
  const p = new Uint8Array(40);
  const v = new DataView(p.buffer);
  const devCode = { EchoBridgeV2: 1, EchoPhoneV2: 2, devkit: 3 }[r.dev] || 1;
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
  const devCode = { EchoBridgeV2: 1, EchoPhoneV2: 2, devkit: 3 }[dev] || 1;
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
  return { talk: p[2], plug: p[3], volSpk: p[14] >> 4, volHs: p[14] & 15, ports };
}

// MSG_HELLO payload (29 bytes).
export function decodeHello(p) {
  if (p.length < 29) return null;
  const v = new DataView(p.buffer, p.byteOffset, p.byteLength);
  let fw = "";
  for (let i = 5; i < 25 && p[i]; i++) fw += String.fromCharCode(p[i]);
  // Custom unit name (bytes 29-48), only from firmware since 2026-12-18.
  let label = "";
  for (let i = 29; i < 49 && i < p.length && p[i]; i++) label += String.fromCharCode(p[i]);
  return { busVer: p[0], msgs: v.getUint32(1, true) >>> 0, fw, build: v.getUint32(25, true), label };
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

export function describeFrame(h) {
  const p = h.payload;
  if (h.msg === MSG.TEXT) return `"${String.fromCharCode(...p)}"`;
  if (h.msg === MSG.BATTERY) {
    const b = decodeBattery(p);
    if (!b) return "battery (too short)";
    const bits = [b.present ? "cell" : "NO CELL", b.charging && "charging", b.usb && "USB", b.full && "full", b.fault && `FAULTS 0x${b.faults.toString(16)}`].filter(Boolean);
    return `${b.pct ?? "?"} %, ${b.mv ?? "?"} mV, ${b.ma ?? "?"} mA, ${b.tempC ?? "?"} °C, ${b.remMah ?? "?"}/${b.fullMah ?? "?"} mAh, ${bits.join(", ")}`;
  }
  if (h.msg === MSG.AUDIO) {
    const a = decodeAudio(p);
    if (!a) return "audio (too short)";
    return a.ports.map((x) => `${x.name} ${x.receiving ? "◀" : ""}${x.in ?? "–"}/${x.out ?? "–"}${x.sending ? "▶" : ""}`).join("  ") + `  vol ${a.volSpk}/${a.volHs}`;
  }
  if (h.msg === MSG.HELLO) {
    const x = decodeHello(p);
    return x ? `${x.label ? `"${x.label}", ` : ""}firmware ${x.fw}, built ${x.build}, bus v${x.busVer}` : "hello (too short)";
  }
  if (h.msg === MSG.CPU) {
    const c = decodeCpu(p);
    if (!c) return "cpu (too short)";
    const f = (v) => (v == null ? "?" : v.toFixed(0) + " %");
    return `core 0 ${f(c.cores[0])}, core 1 ${f(c.cores[1])}, audio ${f(c.audioAvg)} (worst ${f(c.audioWorst)})` + (c.tasks.length ? "; " + c.tasks.slice(0, 5).map((t) => `${t.name} ${t.load.toFixed(1)}`).join(", ") : "");
  }
  if (h.msg === 7) return p.length >= 2 ? `ring coming, up to ${p[0] | (p[1] << 8)} ms` : "ring (too short)";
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
