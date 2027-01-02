// The board's burned-in hardware ID and the serial number list, without any page or
// network in it, so it can be tested on the PC (node tools/hw_id_test/page.mjs).
//
// The ID's bytes: src/board/hw_id_format.h says what each one is. Keep the two in step.

export const TAGS = { bridge: "Echo Bridge", phone: "Echo Phone", dev: "Dev board" };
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
// The ID in a FWINFO line (hw=EchoBridgeV2 hwrev=A1 hwserial=12 hwdate=2026-12-31 hwbatch=3),
// null = none.
export function idOf(info) {
  const m = /^Echo(Bridge|Phone|Dev|Unknown)V(\d+)$/.exec(info.hw || "");
  return m && { type: m[1].toLowerCase(), version: +m[2], rev: (info.hwrev || "-")[0], variant: +(info.hwrev || "").slice(1) || 0, serial: info.hwserial };
}
export const idName = (id) => `${TAGS[id.type] || "unknown device"} V${id.version}${id.rev !== "-" || id.variant ? " Rev " + revName(id.rev, id.variant) : ""}`;
// What Update, Home and Overview show of it. [] = firmware from before IDs.
export const idFacts = (info) =>
  idOf(info) ? [["Serial", sn(idOf(info).type, info.hwserial)], ["PCB revision", revName(idOf(info).rev, idOf(info).variant)], ...(info.hwdate ? [["MFG date", info.hwdate]] : []), ...(+info.hwbatch ? [["PCB batch", info.hwbatch]] : [])]
  : info.hw === "none" ? [["Hardware ID", "none"]] : info.hw === "bad" ? [["Hardware ID", "can't be read"]] : [];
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

// The same bytes for an Echo Phone V1, whose chip keeps them in its user row (updi.js). It
// can be rewritten there, and a phone from before can have no date. Without the last
// seven bytes, which aren't the ID's.
export function encodeId({ type, version, rev, variant = 0, serial, date = "", batch = 0 }) {
  const t = { bridge: 1, phone: 2, dev: 3 }[type], r = rev === "-" ? 0 : rev?.charCodeAt(0) - 64;
  if (!t || !/^[1-9]\d?$/.test(version)) throw new Error("the ID needs a device");
  if (!/^(-|[A-Z])$/.test(rev)) throw new Error("pick the PCB revision");
  if (!/^[1-9]\d{0,5}$/.test(serial)) throw new Error("the serial number has to be 1 to 999999");
  if (!/^\d{1,3}$/.test(variant) || +variant > 255) throw new Error("the parts variant has to be 0 to 255");
  const [, y, m, d] = (/^(20[2-9]\d)-(\d\d)-(\d\d)$/.exec(date) || []).map(Number);
  if (date && !y) throw new Error("the MFG date isn't a date");
  const when = date ? ((y - 2020) << 9) | (m << 5) | d : 0, b = new Uint8Array(25);
  b.set([0x45, 0x43, 1, t, +version, r, +variant, 0, serial & 255, (serial >> 8) & 255, serial >> 16, 0, when & 255, when >> 8, batch & 255, batch >> 8]);
  const c = crc16(b.subarray(0, 23));
  b.set([c & 255, c >> 8], 23);
  return b;
}
// The 32 bytes -> { state: "none" | "bad" | "ok", device, type, version, rev, serial, ... }
export function decodeId(b) {
  if (b.every((x) => x === 0) || b.slice(0, 25).every((x) => x === 0xff)) return { state: "none" };
  if (b[0] !== 0x45 || b[1] !== 0x43 || crc16(b.slice(0, 23)) !== (b[23] | (b[24] << 8))) return { state: "bad" };
  const type = { 1: "bridge", 2: "phone", 3: "dev" }[b[3]] || "unknown";
  const date = b[12] | (b[13] << 8);
  return {
    state: "ok", type, version: b[4], device: `Echo${{ bridge: "Bridge", phone: "Phone", dev: "Dev" }[type] || "Unknown"}V${b[4]}`,
    rev: b[5] ? String.fromCharCode(64 + b[5]) : "-", variant: b[6], batch: b[14] | (b[15] << 8),
    serial: (b[8] | (b[9] << 8) | (b[10] << 16) | (b[11] << 24)) >>> 0,
    date: date ? `${2020 + (date >> 9)}-${two((date >> 5) & 15)}-${two(date & 31)}` : "",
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

// Revision and parts variant as one name: "-" (the first V2 boards), "-1", "A", "A1", "A2".
export const revName = (rev, variant = 0) => (rev || "-") + (+variant || "");

// ---------------------------------------------------------------- the list (CSV)
// status: "new" is a row that's ready to burn, "reserved" is written with the board's
// MAC just before burning, "burned" after the board read back right. "by hand" = an older
// unit with no ID in its chip, typed in (Sam, 2026-12-31). use, sold_to, sold_date and
// note are in the list only, never in the chip.
// Bridges and Phones count for themselves, across hardware versions: there is a
// BR001 and a PH001. Dev boards (DV001), for trying this out, never use up a real number. A
// number is never used again, whatever its status. The chip and the list have only the number.
export const COLUMNS = ["serial", "type", "version", "rev", "date", "batch", "variant", "use", "status", "mac", "sold_to", "sold_date", "first_fw", "fw", "fw_date", "note"];
const LATER = ["sold_to", "sold_date", "first_fw", "fw", "fw_date"]; // a list from before these is fine
const BLANK = Object.fromEntries(LATER.map((k) => [k, ""]));
export const CHIP = ["serial", "version", "rev", "date", "batch", "variant"];

function parseCsv(text) {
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
  return rows;
}
const writeCsv = (cols, rows) => {
  const q = (v) => (/[",\r\n]/.test((v = String(v ?? ""))) ? `"${v.replace(/"/g, '""')}"` : v);
  return [cols, ...rows.map((r) => cols.map((c) => r[c]))].map((r) => r.map(q).join(",") + "\n").join("");
};
export function parseList(text) {
  const rows = parseCsv(text);
  const head = rows.shift()?.map((h) => h.trim().toLowerCase());
  // A list we can't read must stop everything: an empty one would hand out number 1 again.
  if (!head || !COLUMNS.every((c) => LATER.includes(c) || head.includes(c))) throw new Error("the serial list doesn't have the columns this page expects");
  return rows.filter((r) => r.some((c) => c.trim())).map((r, n) => {
    const o = { ...BLANK, ...Object.fromEntries(head.map((h, i) => [h, (r[i] ?? "").trim()])) };
    if (!/^[1-9]\d{0,5}$/.test(o.serial) || !TAGS[o.type]) throw new Error(`line ${n + 2} of the serial list has no valid serial number or type`);
    return o;
  });
}
export function writeList(rows) {
  const cols = [...COLUMNS, ...new Set(rows.flatMap((r) => Object.keys(r)).filter((k) => !COLUMNS.includes(k)))];
  return writeCsv(cols, rows);
}
// What each version and each parts variant is (Sam, 2026-12-31): variants.csv, next to the
// list. Variant 0 = built as designed; "all" = a note on the PCB revision itself, and with
// revision "all" on the whole version.
const VCOLS = ["type", "version", "rev", "variant", "note"];
export function parseVariants(text) {
  const [head, ...rows] = parseCsv(text);
  if (!VCOLS.every((c, i) => head?.[i]?.trim() === c)) throw new Error("the list of parts variants doesn't have the columns this page expects");
  return rows.filter((r) => r.length >= VCOLS.length).map((r) => Object.fromEntries(VCOLS.map((c, i) => [c, r[i].trim()])));
}
export const writeVariants = (rows) => writeCsv(VCOLS, rows);
const sameVariant = (a) => (b) => VCOLS.slice(0, 4).every((c) => String(a[c]) === String(b[c]));
export const variantOf = (variants, unit) => variants.find(sameVariant(unit));
export function setVariant(variants, v) {
  if (!/^[1-9]\d?$/.test(v.version)) throw new Error("the hardware version has to be a number, like 2");
  if (!/^(all|0|[1-9]\d{0,2})$/.test(v.variant) || +v.variant > 255) throw new Error("the parts variant has to be 0 to 255");
  if (!v.note) throw new Error("the note is empty");
  const old = variantOf(variants, v);
  return old ? variants.map((x) => (x === old ? v : x)) : [...variants, v];
}
export function removeVariant(variants, v, rows) {
  const user = +v.variant && rows.find(sameVariant(v));
  if (user) throw new Error(`${name(user)} is that variant, so its note stays`);
  return variants.filter((x) => !sameVariant(v)(x));
}
// How a serial number is written everywhere (Sam, 2027-01-02): BR001, PH001.
const PREFIX = { bridge: "BR", phone: "PH", dev: "DV" };
export const sn = (type, serial) => (PREFIX[type] || "SN") + String(serial).padStart(3, "0");
// What someone typed -> the number: PH007, 7, or SN007 as it was written before. Another
// device's letters stay, so that they're refused as a number.
export const typedSn = (type, text) => text.trim().replace(new RegExp(`^(SN|${PREFIX[type]})?\\s*0*`, "i"), "");
export const nextSerial = (rows, type) => rows.reduce((n, r) => (r.type === type ? Math.max(n, +r.serial) : n), 0) + 1;

const find = (rows, type, serial) => rows.find((r) => r.type === type && +r.serial === +serial);
const name = (r) => `${TAGS[r.type]} ${sn(r.type, r.serial)}`;
// The chip is, or may already be, burned with these values.
export const locked = (r) => r.status === "reserved" || r.status === "burned";

// The next row, filled in from the last one of the same version.
export function newRow(rows, type, version, date) {
  const last = rows.filter((r) => r.type === type && +r.version === +version && r.status !== "by hand").sort((a, b) => b.serial - a.serial)[0];
  const { rev = "-", batch = "0", variant = "0" } = last || {};
  return [...rows, { serial: String(nextSerial(rows, type)), type, version: String(version), rev, date, batch, variant, use: "Bench", status: "new", mac: "", ...BLANK, note: "" }];
}
function checked(rows, unit, self) {
  if (!TAGS[unit.type]) throw new Error("pick the device");
  if (!/^[1-9]\d{0,5}$/.test(unit.serial)) throw new Error("the serial number has to be 1 to 999999");
  if (!/^[1-9]\d?$/.test(unit.version)) throw new Error("the hardware version has to be a number, like 1");
  if (!/^\d{1,5}$/.test(unit.batch) || +unit.batch > 65535) throw new Error("the PCB batch has to be 0 to 65535");
  if (!/^\d{1,3}$/.test(unit.variant) || +unit.variant > 255) throw new Error("the parts variant has to be 0 to 255");
  const taken = find(rows, unit.type, unit.serial);
  if (taken && taken !== self) throw new Error(`${name(unit)} is already taken`);
  return unit;
}
// An older unit, typed in. The date can be unknown.
export const addByHand = (rows, unit) =>
  [...rows, checked(rows, { rev: "-", date: "", batch: "0", variant: "0", use: "", ...BLANK, note: "", ...unit, mac: "", status: "by hand" })];
// What's in a chip can't change, so those values can't either. `was` is the row as it was
// when the form opened: someone else may have changed or burned it since.
export function editRow(rows, was, change) {
  const row = find(rows, was.type, was.serial);
  // (Not the firmware: that fills itself in.)
  if (!row || COLUMNS.some((c) => !/fw/.test(c) && (row[c] ?? "") !== (was[c] ?? ""))) throw new Error(`${name(was)} was changed on another computer meanwhile. Open it again`);
  const next = { ...row, ...change };
  if (locked(row)) for (const k of CHIP) if (next[k] !== row[k]) throw new Error(`${name(row)} is ${row.status}: what's in its chip can't change`);
  if (!locked(row)) checked(rows, next, row);
  return rows.map((r) => (r === row ? next : r));
}
// The firmware a unit with an ID runs, each time it's connected here: the first one seen
// stays, the newest one and the day it was first seen change (Sam, 2026-12-31). Returns
// the same rows if there's nothing new.
export function sawFirmware(rows, type, serial, fw, date) {
  const row = find(rows, type, serial);
  const label = row && hasLabel(row);
  if (!fw || !row || (row.status !== "burned" && !label) || (row.fw === fw && (!label || row.status === "label"))) return rows;
  const next = { ...row, first_fw: row.first_fw || row.fw || fw, fw, fw_date: row.fw === fw ? row.fw_date : date };
  if (label) next.status = "label";
  return rows.map((r) => (r === row ? next : r));
}
// An Echo Phone V1 has a label in its chip instead of a burned ID (phone-v1.js). It can be
// written again, so its row stays open for changes too: status "label". Only asked about
// phones that do have one.
const hasLabel = (r) => r.type === "phone" && +r.version === 1 && !locked(r);
// That label was just written: the list gets the same values, in a new row if it has none.
export function sawLabel(rows, { serial, rev, variant, date }) {
  const row = find(rows, "phone", serial), chip = { rev, variant: String(variant), ...(date ? { date } : {}) };
  if (!row) return [...rows, { serial: String(serial), type: "phone", version: "1", date: "", batch: "0", ...chip, use: "Bench", status: "label", mac: "", ...BLANK, note: "" }];
  if (!hasLabel(row)) throw new Error(`the list has ${name(row)} as another phone`);
  if (row.status === "label" && Object.keys(chip).every((k) => row[k] === chip[k])) return rows;
  return rows.map((r) => (r === row ? { ...r, ...chip, status: "label" } : r));
}
// Only a number that never went near a chip can be taken back.
export function removeRow(rows, type, serial) {
  const row = find(rows, type, serial);
  if (!row || locked(row)) throw new Error("a number that was burned or reserved stays in the list");
  return rows.filter((r) => r !== row);
}

// Gives the row to the board, just before burning it. `board` is the row plus the board's
// MAC, and a date if the row had none. Returns the new rows, or throws why not. The same board with the same values again
// is fine: a burn that was cut short goes on.
export function reserve(rows, board) {
  const mine = rows.find((r) => r.mac === board.mac);
  if (mine && mine.status !== "reserved") throw new Error(`this board is already in the list, as ${name(mine)}`);
  if (mine && +mine.serial !== +board.serial) throw new Error(`this board already has ${sn(mine.type, mine.serial)} reserved: burn that row`);
  const row = find(rows, board.type, board.serial);
  if (!row) throw new Error(`${name(board)} isn't in the list any more`);
  if (row !== mine && row.status !== "new") throw new Error(`${name(board)} is already taken`);
  if (!board.date || CHIP.some((k) => String(row[k]) !== String(board[k]) && !(k === "date" && !row.date))) throw new Error(`${name(board)} was changed on another computer meanwhile. Look at it again`);
  return rows.map((r) => (r === row ? { ...r, date: board.date, mac: board.mac, status: "reserved" } : r));
}
// After the board read back right (or a board with an ID that the list doesn't know).
export function confirm(rows, board) {
  const taken = rows.find((r) => r.type === board.type && +r.serial === +board.serial);
  if (taken && taken.mac !== board.mac) throw new Error(`another unit has ${TAGS[board.type]} ${sn(board.type, board.serial)} in the list`);
  const other = rows.find((r) => r.mac === board.mac && r !== taken);
  if (other) throw new Error(`the list has this board as ${TAGS[other.type]} ${sn(other.type, other.serial)}`);
  const row = { use: "Bench", ...BLANK, note: "", ...taken, ...board, status: "burned" };
  return taken ? rows.map((r) => (r === taken ? row : r)) : [...rows, row];
}
