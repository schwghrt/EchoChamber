// The board's burned-in hardware ID and the serial number list, without any page or
// network in it, so it can be tested on the PC (node tools/hw_id_test/page.mjs).
//
// The ID's bytes: src/board/hw_id_format.h says what each one is. Keep the two in step.

export const TAGS = { bridge: "Echo Bridge", phone: "Echo Phone" };
// The firmware files, and the boards each one is for: type, hardware version, PCB
// revisions, and the memory in the module's chip. A revision with other pins can share a
// file (the firmware looks at the ID), one with another module can't. Matches TYPE,
// HW_VERSION, KNOWN_VARIANTS and PSRAM_MB in src/board/*.h.
export const FILES = {
  EchoBridgeV2: { name: "Echo Bridge V2", type: "bridge", version: 2, revs: ["-"], psramMb: 2, flashKb: 4096 },
  EchoPhoneV2: { name: "Echo Phone V2", type: "phone", version: 2, revs: ["-"], psramMb: 8, flashKb: 16384 },
};
// The file for a board with an ID, null = none on this page.
export const fileFor = (id) =>
  Object.keys(FILES).find((t) => FILES[t].type === id.type && FILES[t].version === +id.version && FILES[t].revs.includes(id.rev)) || null;
// The ID in a FWINFO line (hw=EchoBridgeV2 hwrev=A1 hwserial=12), null = none.
export function idOf(info) {
  const m = /^Echo(Bridge|Phone|Unknown)V(\d+)$/.exec(info.hw || "");
  return m && { type: m[1].toLowerCase(), version: +m[2], rev: (info.hwrev || "-")[0], variant: +(info.hwrev || "").slice(1) || 0, serial: info.hwserial };
}
export const idName = (id) => `${TAGS[id.type] || "unknown device"} V${id.version}${id.rev === "-" ? "" : " Rev " + revName(id.rev, id.variant)}`;
export const EFUSE_PSRAM = 0x60007054; // EFUSE_RD_MAC_SPI_SYS_4_REG, PSRAM_CAP in bits 3-4
export const psramMb = (reg) => ({ 1: 8, 2: 2 })[(reg >>> 3) & 3] || 0;
export const EFUSE_USER_DATA = 0x6000707c; // EFUSE_RD_USR_DATA0_REG, 8 words

export function crc16(d) {
  let c = 0xffff;
  for (const x of d) {
    let t = (x ^ c) & 0xff;
    t = (t ^ (t << 4)) & 0xff;
    c = ((c >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xffff;
  }
  return c;
}
const two = (n) => String(n).padStart(2, "0");

// The 32 bytes -> { state: "none" | "bad" | "ok", device, type, version, rev, serial, ... }
export function decodeId(b) {
  if (b.every((x) => x === 0)) return { state: "none" };
  if (b[0] !== 0x45 || b[1] !== 0x43 || crc16(b.slice(0, 23)) !== (b[23] | (b[24] << 8))) return { state: "bad" };
  const type = { 1: "bridge", 2: "phone" }[b[3]] || "unknown";
  const date = b[12] | (b[13] << 8);
  return {
    state: "ok", type, version: b[4], device: `Echo${{ bridge: "Bridge", phone: "Phone" }[type] || "Unknown"}V${b[4]}`,
    rev: b[5] ? String.fromCharCode(64 + b[5]) : "-", variant: b[6], batch: b[14] | (b[15] << 8),
    serial: (b[8] | (b[9] << 8) | (b[10] << 16) | (b[11] << 24)) >>> 0,
    date: `${2020 + (date >> 9)}-${two((date >> 5) & 15)}-${two(date & 31)}`,
  };
}

// "HWID <word> key=value ..." -> { word, key: value ... }
export function parseHwid(line) {
  const m = line.match(/HWID (?:(PLAN|DONE|PRACTICE|ERR) ?)?(.*)$/);
  if (!m) return null;
  const o = { word: m[1] || "STATE", text: m[2].trim() };
  if (m[1] !== "ERR") for (const k of m[2].matchAll(/(\w+)=(\S+)/g)) o[k[1]] = k[2];
  return o;
}

// Revision and parts variant as one name: "-" (the first V2 boards), "A", "A1", "A2".
export const revName = (rev, variant = 0) => (!rev || rev === "-" ? (+variant ? `- variant ${+variant}` : "-") : rev + (+variant || ""));

// ---------------------------------------------------------------- the list (CSV)
// status: "reserved" is written before burning, "burned" after the board read back
// right. A number is never used again, whatever its status.
export const COLUMNS = ["serial", "type", "version", "rev", "date", "batch", "variant", "use", "status", "mac", "note"];

export function parseList(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const t = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (t[i + 1] === '"') (cell += '"'), i++;
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\n") row.push(cell), rows.push(row), (row = []), (cell = "");
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  const head = rows.shift()?.map((h) => h.trim().toLowerCase());
  // A list we can't read must stop everything: an empty one would hand out number 1 again.
  if (!head || !COLUMNS.every((c) => head.includes(c))) throw new Error("the serial list doesn't have the columns this page expects");
  return rows.filter((r) => r.some((c) => c.trim())).map((r, n) => {
    const o = Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()]));
    if (!/^[1-9]\d{0,5}$/.test(o.serial) || !TAGS[o.type]) throw new Error(`line ${n + 2} of the serial list has no valid serial number or type`);
    return o;
  });
}
export function writeList(rows) {
  const q = (v) => (/[",\r\n]/.test((v = String(v ?? ""))) ? `"${v.replace(/"/g, '""')}"` : v);
  const cols = [...COLUMNS, ...new Set(rows.flatMap((r) => Object.keys(r)).filter((k) => !COLUMNS.includes(k)))];
  return [cols, ...rows.map((r) => cols.map((c) => r[c]))].map((r) => r.map(q).join(",") + "\n").join("");
}
export const nextSerial = (rows, type) => rows.reduce((n, r) => (r.type === type ? Math.max(n, +r.serial) : n), 0) + 1;

// Puts `board` in the list as reserved. Returns the new rows, or throws why not. The
// same board with the same values again is fine: a burn that was cut short goes on.
export function reserve(rows, board) {
  const same = (r) => r.type === board.type && +r.serial === +board.serial;
  const mine = rows.find((r) => r.mac === board.mac);
  if (mine) {
    if (mine.status !== "reserved") throw new Error(`this board is already in the list, as ${TAGS[mine.type]} ${mine.serial}`);
    if (!same(mine)) throw new Error(`this board already has number ${mine.serial} reserved: use that one`);
    return rows.map((r) => (r === mine ? { ...r, ...board, status: "reserved" } : r));
  }
  if (rows.some(same)) throw new Error(`${TAGS[board.type]} number ${board.serial} is already taken`);
  return [...rows, { ...board, status: "reserved" }];
}
// After the board read back right (or a board with an ID that the list doesn't know).
export function confirm(rows, board) {
  const taken = rows.find((r) => r.type === board.type && +r.serial === +board.serial);
  if (taken && taken.mac !== board.mac) throw new Error(`another board has ${TAGS[board.type]} number ${board.serial} in the list`);
  const other = rows.find((r) => r.mac === board.mac && r !== taken);
  if (other) throw new Error(`the list has this board as ${TAGS[other.type]} ${other.serial}`);
  const row = { use: "bench", note: "", ...taken, ...board, status: "burned" };
  return taken ? rows.map((r) => (r === taken ? row : r)) : [...rows, row];
}
