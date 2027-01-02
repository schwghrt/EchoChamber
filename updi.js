// Programs an ATtiny1616 over its one-wire UPDI pin, through a USB serial adapter made
// for it (Adafruit UPDI Friend). For the Echo Phone V1, which has no USB and no bootloader.
//
// No page in here, so it can be tested on the PC (node tools/updi_test/test.mjs). The
// protocol is the one megaTinyCore's SerialUPDI uses, kept at 115200 baud throughout.
//
// This file never writes a fuse. One of them (SYSCFG0) decides if the pin is for
// programming at all; with the wrong value the chip can't be reached again without 12 V.

const SYNC = 0x55, ACK = 0x40;
const CS = { STATUSA: 0, CTRLA: 2, CTRLB: 3, KEY_STATUS: 7, RESET_REQ: 8, SYS_STATUS: 11 };
const NVM = 0x1000, SIGROW = 0x1100, FUSES = 0x1280, USERROW = 0x1300, FLASH = 0x8000;
const CMD = { ERASE_WRITE: 3, CLEAR_BUFFER: 4 };
export const CHIP = { name: "ATtiny1616", id: "1e9421", flash: 16384, page: 64 };
export const BAUD = 115200;
// 10 MHz is made from the 20 MHz oscillator, so the firmware needs fuse 2 to say 20 MHz.
export const OSC_20MHZ = 2;

const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The serial port as bytes in and out. Everything sent comes back too: one wire.
export class Wire {
  constructor(port, parity = "even") {
    this.port = port;
    this.parity = parity;
    this.got = [];
    this.wake = null;
  }
  async open(baudRate = BAUD, stopBits = 2) {
    await this.port.open({ baudRate, dataBits: 8, parity: this.parity, stopBits, bufferSize: 4096 });
    try {
      await this.port.setSignals({ requestToSend: false, dataTerminalReady: false });
    } catch {}
    this.got = [];
    this.closing = false;
    this.writer = this.port.writable.getWriter();
    this.loop = this.readLoop();
  }
  async readLoop() {
    // A parity error or a break ends the stream, and the port then gives a new one.
    while (!this.closing && this.port.readable) {
      try {
        this.reader = this.port.readable.getReader();
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          for (const b of value) this.got.push(b);
          this.wake?.();
        }
      } catch {
        await sleep(5);
      } finally {
        try { this.reader.releaseLock(); } catch {}
      }
    }
    this.gone = !this.closing;
    this.wake?.();
  }
  write(bytes) {
    return this.writer.write(Uint8Array.from(bytes));
  }
  // n bytes, or fewer if they don't come in time.
  async read(n, ms) {
    const end = performance.now() + ms;
    while (this.got.length < n && !this.gone) {
      const left = end - performance.now();
      if (left <= 0) break;
      await new Promise((r) => {
        const t = setTimeout(r, left);
        this.wake = () => (clearTimeout(t), r());
      });
    }
    this.wake = null;
    if (this.gone) throw new Error("the adapter was unplugged");
    return this.got.splice(0, n);
  }
  flush() {
    this.got = [];
  }
  async close() {
    this.closing = true;
    try { await this.reader?.cancel(); } catch {}
    try { await this.loop; } catch {}
    try { this.writer?.releaseLock(); } catch {}
    try { await this.port.close(); } catch {}
  }
  // Two long lows, which put the chip's UPDI back to its start whatever it was doing:
  // a zero at 300 baud holds the line low for more than the 24.6 ms it asks for.
  async doubleBreak() {
    await this.close();
    await this.open(300, 1);
    await this.write([0]);
    await this.read(1, 300);
    await sleep(20);
    await this.close();
    await this.open();
  }
}

// EEPROM byte 32 on. Ends at the first byte that isn't a letter, 0xff when it's empty.
export const NAME = 0x1420, NAME_MAX = 20;
export function rowName(b) {
  const end = b.findIndex((c) => c < 0x20 || c > 0x7e);
  return String.fromCharCode(...b.subarray(0, end < 0 ? b.length : end));
}

export class Updi {
  constructor(wire, log = () => {}) {
    this.w = wire;
    this.log = log;
  }
  async send(bytes) {
    this.w.flush();
    await this.w.write(bytes);
    const echo = await this.w.read(bytes.length, 400 + bytes.length);
    const wrong = echo.length < bytes.length ? "the adapter doesn't hear itself. Is it a UPDI adapter?" : hex(echo) !== hex(bytes) ? "the signal on the programming wire is garbled" : "";
    if (wrong) throw Object.assign(new Error(wrong), { heard: `sent ${hex(bytes)}, heard ${hex(echo) || "nothing"}` });
  }
  async ask(bytes, n) {
    await this.send(bytes);
    const r = await this.w.read(n, 300 + n);
    if (r.length < n) throw new Error("no answer from the chip");
    return r;
  }
  async ack(bytes) {
    if ((await this.ask(bytes, 1))[0] !== ACK) throw new Error("the chip didn't accept a command");
  }
  async readCs(a) {
    return (await this.ask([SYNC, 0x80 | a], 1))[0];
  }
  writeCs(a, v) {
    return this.send([SYNC, 0xc0 | a, v]);
  }
  async readByte(a) {
    return (await this.ask([SYNC, 0x04, a & 255, a >> 8], 1))[0];
  }
  async writeByte(a, v) {
    // Flash only ever changes through its page buffer, fuses never.
    if (a >= FUSES && a < FUSES + 0x20) throw new Error("fuses are off limits");
    await this.ack([SYNC, 0x44, a & 255, a >> 8]);
    await this.ack([v]);
  }
  pointer(a) {
    return this.ack([SYNC, 0x69, a & 255, a >> 8]);
  }
  async read(a, n) {
    const out = [];
    while (out.length < n) {
      const k = Math.min(128, n - out.length);
      await this.pointer(a + out.length);
      out.push(...(await this.ask([SYNC, 0xa0, k - 1, SYNC, 0x24], k)));
    }
    return Uint8Array.from(out);
  }
  async setup() {
    await this.writeCs(CS.CTRLB, 0x08); // no collision detection
    await this.writeCs(CS.CTRLA, 0x06); // shortest wait before answers
    return (await this.readCs(CS.STATUSA)) !== 0;
  }

  // Wakes the chip's UPDI. The firmware keeps running.
  async wake() {
    let ok = false;
    try {
      await this.w.write([0]); // a plain break is enough when it's fresh
      await this.w.read(1, 100);
      ok = await this.setup();
    } catch (e) {
      if (/unplugged|hear itself/.test(e.message)) throw e;
    }
    if (!ok) {
      this.log("(no answer yet: resetting the chip's programming pin)");
      await this.w.doubleBreak();
      if (!(await this.setup())) throw new Error("no answer from the chip");
    }
  }
  // Checks it's the right chip.
  async identify() {
    const sig = await this.read(SIGROW, 13), id = hex(sig.subarray(0, 3));
    this.serial = hex(sig.subarray(3)); // from the factory, different in every chip
    if (id !== CHIP.id) throw new Error(`this chip is a different one (${id}), not the Echo Phone V1's ${CHIP.name}`);
    this.fuses = await this.read(FUSES, 9);
    this.log(`(${CHIP.name}, fuses ${hex(this.fuses)})`);
  }
  // For programming: the firmware is held in reset from here to release().
  async connect() {
    await this.wake();
    if (!((await this.readCs(CS.SYS_STATUS)) & 8)) {
      await this.send([SYNC, 0xe0]);
      await this.send(Array.from("NVMProg ", (c) => c.charCodeAt(0)).reverse());
      if (!((await this.readCs(CS.KEY_STATUS)) & 16)) throw new Error("the chip didn't accept the programming key");
      await this.reset();
      const end = performance.now() + 500;
      for (;;) {
        const s = await this.readCs(CS.SYS_STATUS);
        if (s & 8) break;
        if (performance.now() > end) throw new Error(s & 1 ? "the chip is locked" : "the chip didn't go into programming mode");
      }
    }
    await this.identify();
  }
  // For looking at the phone while its firmware runs (test-v1.js): all memory and registers
  // can be read and written like that too, only the flash and the like can't be programmed.
  async attach() {
    await this.wake();
    if ((await this.readCs(CS.SYS_STATUS)) & 1) throw new Error("the chip is locked");
    await this.identify();
  }
  async reset() {
    await this.writeCs(CS.RESET_REQ, 0x59);
    await this.writeCs(CS.RESET_REQ, 0);
  }
  async readFlash(progress = () => {}) {
    const out = new Uint8Array(CHIP.flash);
    for (let a = 0; a < CHIP.flash; a += 1024) {
      out.set(await this.read(FLASH + a, 1024), a);
      progress((a + 1024) / CHIP.flash);
    }
    return out;
  }
  async nvmReady() {
    const end = performance.now() + 1000;
    for (;;) {
      const s = await this.readByte(NVM + 2);
      if (s & 4) throw new Error("the chip reports a write error");
      if (!(s & 3)) return;
      if (performance.now() > end) throw new Error("the chip stays busy");
    }
  }
  // Writes the whole flash, 0xff after the end of the image, page by page. Each page is
  // erased as it's written, so there's no chip erase and the saved settings stay.
  async writeFlash(image, progress = () => {}) {
    if (image.length > CHIP.flash) throw new Error("the firmware is too big for the chip");
    const full = new Uint8Array(CHIP.flash).fill(0xff);
    full.set(image);
    await this.nvmReady();
    await this.writeByte(NVM, CMD.CLEAR_BUFFER);
    await this.nvmReady();
    for (let a = 0; a < CHIP.flash; a += CHIP.page) {
      await this.pointer(FLASH + a);
      // In one go: answers off, repeat, store 32 words, answers on again.
      await this.send([SYNC, 0xc2, 0x0e, SYNC, 0xa0, CHIP.page / 2 - 1, SYNC, 0x65, ...full.subarray(a, a + CHIP.page), SYNC, 0xc2, 0x06]);
      await this.writeByte(NVM, CMD.ERASE_WRITE);
      await this.nvmReady();
      progress((a + CHIP.page) / CHIP.flash);
    }
    return full;
  }
  // The user row: 32 bytes next to the EEPROM that neither an update nor a chip erase
  // touches (datasheet, Memories, User Row). Written like the EEPROM: only the bytes put
  // in the page buffer change.
  readUserRow() {
    return this.read(USERROW, 32);
  }
  writeUserRow(bytes) {
    return this.writeRow(USERROW, bytes);
  }
  // The name someone gave the phone: in its EEPROM, which an update leaves alone too. The firmware
  // has its settings in the first bytes, and sends the name on the cave line (LineMessage.cpp).
  async readName() {
    return rowName(await this.read(NAME, NAME_MAX));
  }
  writeName(name) {
    return this.writeRow(NAME, Uint8Array.from({ length: NAME_MAX }, (_, i) => (i < name.length ? name.charCodeAt(i) : 0xff)));
  }
  // Up to 32 bytes of the user row or the EEPROM, all in one of their pages of 32.
  async writeRow(at, bytes) {
    if (bytes.length > 32) throw new Error("too long for the chip's memory");
    await this.nvmReady();
    await this.writeByte(NVM, CMD.CLEAR_BUFFER);
    await this.nvmReady();
    for (let i = 0; i < bytes.length; i++) await this.writeByte(at + i, bytes[i]);
    await this.writeByte(NVM, CMD.ERASE_WRITE);
    await this.nvmReady();
  }
  // Lets the firmware run again and switches the chip's UPDI off until the next break.
  async release() {
    await this.reset();
    await this.writeCs(CS.CTRLB, 0x0c);
  }
}

// ---------------------------------------------------------------- firmware files
// Intel HEX (the Arduino IDE's export) or a plain flash image -> bytes.
export function parseFirmware(bytes) {
  let data = bytes;
  if (bytes[0] === 0x3a) {
    data = new Uint8Array(CHIP.flash).fill(0xff);
    let top = 0, ended = false;
    for (const line of new TextDecoder().decode(bytes).split(/\r?\n/)) {
      if (!line.trim()) continue;
      const m = /^:((?:[0-9a-f]{2})+)\s*$/i.exec(line);
      const b = m && m[1].match(/../g).map((x) => parseInt(x, 16));
      if (!b || b.length !== b[0] + 5 || b.reduce((s, x) => s + x, 0) & 255) throw new Error("the .hex file is damaged");
      const [n, hi, lo, type] = b, a = (hi << 8) | lo;
      if (type === 1) ended = true;
      else if (type !== 0) {
        if ((type === 2 || type === 4) && b.slice(4, 4 + n).some((x) => x)) throw new Error("the firmware is too big for the chip");
      } else {
        if (a + n > CHIP.flash) throw new Error("the firmware is too big for the chip");
        data.set(b.slice(4, 4 + n), a);
        top = Math.max(top, a + n);
      }
    }
    if (!ended) throw new Error("the .hex file is cut off");
    data = data.slice(0, top);
  }
  if (data[0] === 0xe9) throw new Error("this is firmware for an ESP32, so for a V2 device");
  if (data.length > CHIP.flash) throw new Error("the firmware is too big for the chip");
  // The first instruction is a jump to the start: jmp, or rjmp in a small program.
  if (data.length < 256 || !((data[0] === 0x0c && data[1] === 0x94) || (data[1] & 0xf0) === 0xc0)) throw new Error("this isn't firmware for the Echo Phone V1");
  return data;
}

// What the image says it is (EchoPhone.ino, firmwareTag): { rev, version }, null = no
// tag, so from before Echo Chamber.
export function firmwareTag(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  const m = /ECHODEV:EchoPhoneV1([A-Z]);FW:([^;]{1,24});/.exec(s);
  return m && { rev: m[1], version: m[2] };
}
export const isBlank = (bytes) => bytes.every((b) => b === 0xff);
export const sameBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---------------------------------------------------------------- firmware without a tag
// `past` is v1/past.json (EchoPhone, tools/past.py): every version up to 1.1.1, the
// releases with their image. Gives { version, rev } for a release, { after, before, date,
// rev } for a version in between, { like: [versions], rev } for one that isn't the same
// as any but most like these, null = none of them. rev is left out where nothing says it.
export async function pastVersion(flash, past) {
  const full = new Uint8Array(CHIP.flash).fill(0xff);
  full.set(flash);
  const sha = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", full)));
  const releases = past.filter((p) => p.image), same = past.find((p) => p.sha256 === sha);
  if (same?.version) return { version: same.version, rev: same.rev };
  if (same) return { after: same.after, before: releases.filter((p) => p.version > same.after).map((p) => p.version).sort()[0], date: same.date, rev: same.rev };
  const mine = pieces(flash), scored = releases.map((p) => ({ ...p, score: alike(mine, pieces(Uint8Array.from(atob(p.image), (c) => c.charCodeAt(0)))) }));
  const best = Math.max(...scored.map((p) => p.score));
  // The same code built with another megaTinyCore scores about 75 %, another release's
  // code 65 % or less, except 1.1.0 and 1.1.1, which are too close to tell apart then.
  if (!(best >= 0.7)) return null;
  const near = scored.filter((p) => p.score > best - 0.05);
  return { like: [...new Set(near.map((p) => p.version))].sort(), rev: near.every((p) => p.rev === near[0].rev) ? near[0].rev : undefined };
}
// Every run of 4 instructions, without the addresses and numbers in them: those move when
// anything before them gets longer.
function pieces(b) {
  const end = b.length - [...b].reverse().findIndex((x) => x !== 0xff), w = [], out = new Set();
  for (let i = 0; i + 1 < end; i += 2) {
    const x = b[i] | (b[i + 1] << 8);
    const long = (x & 0xfc0f) === 0x9000 || (x & 0xfe0c) === 0x940c; // lds, sts, jmp, call
    w.push((x & 0xe000) === 0xc000 ? x & 0xf000 : (x & 0xf000) === 0xe000 ? x & 0xf0f0 : x); // rjmp, rcall, ldi
    if (long) i += 2;
  }
  for (let i = 0; i + 4 <= w.length; i++) out.add(w.slice(i, i + 4).join());
  return out;
}
function alike(a, b) {
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
}
