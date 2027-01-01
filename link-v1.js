// Two ways to look into an Echo Phone V1 while its firmware runs, for its self-test
// (test-v1.js): its UPDI pin in the K2 connector, or the serial header inside the case.
// Both read and write the same memory and registers, so the tests don't care which it is.
//
// Nothing in here needs the page, so it can be tested on the PC (tools/updi_test).
import { BAUD, Updi, Wire } from "./updi.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Works with any firmware: the chip itself does it.
export class UpdiLink {
  constructor(port, log) {
    this.w = new Wire(port);
    this.u = new Updi(this.w, log);
  }
  async open() {
    await this.w.open(BAUD);
    try {
      await this.u.attach();
    } catch (e) {
      await this.w.close();
      throw e;
    }
  }
  read(a, n = 1) {
    return n === 1 ? this.u.readByte(a).then((b) => Uint8Array.of(b)) : this.u.read(a, n);
  }
  write(a, v) {
    return this.u.writeByte(a, v);
  }
  restart() {
    return this.u.reset();
  }
  // The phone starts afresh, whatever a test left behind.
  async close() {
    await this.u.release().catch(() => {});
    await this.w.close();
  }
}

// Needs firmware that answers on the header: EchoPhone, TestPort.cpp, which says how.
const START = 0xe5, SWRR = 0x41;
export class SerialLink {
  constructor(port) {
    this.w = new Wire(port, "none");
  }
  async open() {
    await this.w.open(57600, 1);
    try {
      await this.read(0x1100, 3);
    } catch (e) {
      await this.w.close();
      throw e;
    }
  }
  frame(count, a, v) {
    const f = [START, count, a & 255, a >> 8, v];
    return [...f, f.reduce((s, x) => s + x, 0) & 255];
  }
  async ask(count, a, v = 0) {
    // Again when an answer is missing or damaged. A question twice does no harm.
    for (let i = 0; i < 4; i++) {
      this.w.flush();
      await this.w.write(this.frame(count, a, v));
      const r = await this.w.read(count + 2, 150 + count);
      if (r.length === count + 2 && r[0] === START && (r.slice(0, -1).reduce((s, x) => s + x, 0) & 255) === r.at(-1)) return Uint8Array.from(r.slice(1, -1));
    }
    throw new Error("no answer on the serial header");
  }
  async read(a, n = 1) {
    const out = [];
    while (out.length < n) out.push(...(await this.ask(Math.min(32, n - out.length), a + out.length)));
    return Uint8Array.from(out);
  }
  async write(a, v) {
    await this.ask(0, a, v);
  }
  async restart() {
    // No answer comes: it restarts at once. Twice, in case the first was garbled; the
    // second is lost in the restart otherwise.
    for (let i = 0; i < 2; i++) await this.w.write(this.frame(0, SWRR, 1)), await sleep(5);
  }
  async close() {
    await this.restart().catch(() => {});
    await sleep(20);
    await this.w.close();
  }
}

// ---------------------------------------------------------------- the phone's own parts
// Registers of the ATtiny1616, and what the board has on its pins (EchoPhone.ino).
const TCA0 = 0x0a00, TCB1 = 0x0a50, TCA_RUN = 0x0b, TWI0 = 0x0810, ADC1_RES = 0x0650;
const M = { CTRLB: TWI0 + 4, STATUS: TWI0 + 5, ADDR: TWI0 + 7, DATA: TWI0 + 8 };
export const CODEC = 0x1a, LED_BATTERY = 0x28, LED_VOLUME = 0x29;

export class PhoneV1 {
  constructor(link) {
    this.link = link;
  }
  // Every switch and signal the firmware reads, and the ring generator it drives.
  async pins() {
    const a = (await this.link.read(0x0408))[0], c = (await this.link.read(0x0448))[0];
    return { ring: !(a & 8), ringA: (a >> 4) & 1, ringB: (a >> 5) & 1, i2c: (a >> 1) & 3, lineRings: !(c & 1), headset: !(c & 2), talk: !(c & 4), ringOn: !!(c & 8) };
  }
  // Is it firmware of the kind these tests know, up and running?
  async running() {
    const [ctrl, mode] = await this.link.read(TCA0, 2), twi = (await this.link.read(TWI0 + 3))[0];
    return ctrl === TCA_RUN && mode === 3 && !!(twi & 1);
  }
  // Does the job while the firmware waits. Its clock is stopped: it then stays in the next
  // delay() it gets to, within a few ms, and the I2C bus and the ADC are free.
  async hold(job) {
    await this.link.write(TCA0, TCA_RUN & ~1);
    try {
      await sleep(30);
      return await job();
    } finally {
      await this.link.write(TCA0, TCA_RUN);
    }
  }
  // One I2C write, done with the chip's own bus hardware. false = nobody answers there.
  async i2c(addr, bytes) {
    const state = async () => {
      for (let i = 0; i < 20; i++) {
        const s = (await this.link.read(M.STATUS))[0];
        if (s & 0x40) return s;
      }
      throw new Error("the phone's I2C bus is stuck");
    };
    if (((await this.link.read(M.STATUS))[0] & 3) !== 1) throw new Error("the phone's I2C bus is stuck");
    await this.link.write(M.ADDR, addr << 1);
    let s = await state();
    // 0x10 = not acknowledged, 0x0c = lost the bus or an error on it.
    for (const b of bytes) {
      if (s & 0x1c) break;
      await this.link.write(M.DATA, b);
      s = await state();
    }
    await this.link.write(M.CTRLB, 3);
    return !(s & 0x1c);
  }
  // Each of the three chips, with a write that changes nothing.
  chipsThere() {
    return this.hold(async () => {
      const out = {};
      // The codec's register 15 is its reset, so an address alone must do; the LED drivers
      // get one register number and no data.
      for (const [k, a, b] of [["codec", CODEC, []], ["battery", LED_BATTERY, [0x0f]], ["volume", LED_VOLUME, [0x0f]]]) {
        out[k] = false;
        for (let i = 0; i < 3 && !out[k]; i++) out[k] = await this.i2c(a, b);
      }
      return out;
    });
  }
  // The battery as the firmware last measured it, in volts.
  async battery() {
    const [lo, hi] = await this.hold(() => this.link.read(ADC1_RES, 2));
    return (lo | (hi << 8)) * 0.00984;
  }
  // How far off the chip's clock runs, 0.01 = 1 % fast: its timer TCB1, which the firmware
  // only uses while it sends a message on the cave line, against this computer's clock for 5 s.
  // ratio = measured, unsure = how wrong that can be because the answers take a while,
  // factory = what the chip's maker measured and wrote into it.
  async clock(ms = 5000, time = () => performance.now()) {
    const now = async () => {
      // The quickest of a few answers says best when it was read.
      let best;
      for (let i = 0; i < 6; i++) {
        const t = time(), [lo, hi] = await this.link.read(TCB1 + 0x0a, 2), took = time() - t;
        if (!best || took < best.took) best = { took, at: t + took / 2, n: lo | (hi << 8) };
      }
      return best;
    };
    for (let tries = 0; tries < 3; tries++) {
      for (const [a, v] of [[0, 0], [5, 0], [1, 0], [0xc, 0xff], [0xd, 0xff], [0, 5]]) await this.link.write(TCB1 + a, v); // on TCA0's clock, 10 MHz / 64
      const first = await now(), hz = 156250;
      // It turns over every 0.42 s. So it's enough to know the time to a tenth of a second.
      await sleep(ms);
      const last = await now(), ok = (await this.link.read(TCB1))[0] === 5;
      if (!ok) { await sleep(1000); continue; } // the firmware took it, to send a message
      await this.link.write(TCB1, 0);
      const s = (last.at - first.at) / 1000, turns = Math.round((s * hz - (last.n - first.n)) / 65536);
      const e = (await this.link.read(0x1124))[0];
      return { ratio: (turns * 65536 + last.n - first.n) / (s * hz) - 1, unsure: (first.took + last.took) / 2000 / s, factory: (e > 127 ? e - 256 : e) / 1024 };
    }
    return null;
  }
  // All lights in one color: 4 for the battery, 5 for the volume, 2 headset, 1 speaker.
  // Inside hold(), for as long as they're looked at: up to 1.1.1 at least, the firmware
  // writes the battery's again 10 times a second.
  async lights(rgb) {
    const all = (n) => Array.from({ length: n }, () => rgb).flat();
    await this.i2c(LED_BATTERY, [0x0f + 3 * 4, ...all(4)]);
    await this.i2c(LED_VOLUME, [0x0f, ...all(8)]);
  }
}
