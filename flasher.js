// Echo firmware updater (web/flasher). Talks to the unit over Web Serial.
//
// Normal update: the running firmware receives the image (console commands
// fwinfo / fwupdate, src/update/fw_update.cpp), writes it into its spare
// app slot and reboots into it; the new firmware confirms itself after its
// board check, or the bootloader goes back to the old one.
// Recovery: esptool-js through the ROM loader writes bootloader, partition
// table and app (first install, or a unit with no working updater).
import { ESPLoader, Transport } from "./vendor/esptool-js-0.5.7.js";
import { initMonitor } from "./monitor.js";
import { deviceIcon } from "./icons.js";
import { initPhoneV1 } from "./phone-v1.js";
import { initTestV1 } from "./test-v1.js";
import { EFUSE_PSRAM, EFUSE_USER_DATA, FILES as DEVICES, decodeId, fileFor, idFacts, idName, idOf, psramMb, sn } from "./hwid.js";

const $ = (id) => document.getElementById(id);
// CP2102N (Echo Bridge computer port) and the ESP32-S3's own USB (Echo Phone).
const FILTERS = [
  { usbVendorId: 0x10c4, usbProductId: 0xea60 },
  { usbVendorId: 0x303a, usbProductId: 0x1001 },
  // USB-serial adapters on the Echo Phone's debug header, for us: FTDI, CH340, Prolific.
  { usbVendorId: 0x0403 }, { usbVendorId: 0x1a86 }, { usbVendorId: 0x067b },
];
// The firmware file the board needs: from its burned-in ID, and without one the same as
// what's on it. "" = this page has none for that board.
const boardOf = (i) => (idOf(i) ? fileFor(idOf(i)) || "" : i.hwwait ? "" : i.device);
const devName = (tag) => DEVICES[tag]?.name || tag;
const unitTitle = (i) => (idOf(i) ? idName(idOf(i)) : onlyIds(i) ? "Dev board V1" : devName(i.device));
const onlyIds = (i) => /^EchoDev/.test(i.device); // env EchoDevBoard
const CONFIRM_S = 20; // fw_update.cpp CONFIRM_MS
const PROMPTS_ADDR = 0x2d0000; // partitions.csv "prompts"

// ---------------------------------------------------------------- helpers
const logEl = $("log");
function log(s) {
  logEl.textContent += s + "\n";
  if (logEl.textContent.length > 60000) logEl.textContent = logEl.textContent.slice(-40000);
  logEl.scrollTop = logEl.scrollHeight;
}
function msg(el, text, kind = "") {
  el.className = "msg " + kind;
  el.textContent = text;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kb = (n) => (n / 1024).toFixed(0) + " KB";

let CRC_TABLE;
function crc32(u8) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Reads what an app image says about itself: ESP32-S3 header, the ESP-IDF
// app description (version, build date and time) and our ECHODEV tag.
function parseImage(u8) {
  const str = (off, len) => {
    let s = "";
    for (let i = off; i < off + len && u8[i]; i++) s += String.fromCharCode(u8[i]);
    return s;
  };
  if (u8.length < 0x1000 || u8[0] !== 0xe9) return { error: "This isn't an ESP32 firmware image (.bin)." };
  const chip = u8[12] | (u8[13] << 8);
  if (chip !== 9) return { error: "This image is for a different chip, not the ESP32-S3." };
  const magic = (u8[0x20] | (u8[0x21] << 8) | (u8[0x22] << 16) | (u8[0x23] << 24)) >>> 0;
  if (magic !== 0xabcd5432) return { error: "This looks like a bootloader or other file, not the app firmware." };
  // ECHODEV:<letters/digits>;  (the receiver checks the same thing)
  let device = null;
  const P = [69, 67, 72, 79, 68, 69, 86, 58]; // "ECHODEV:"
  outer: for (let i = 0; i < u8.length - 12; i++) {
    if (u8[i] !== 69) continue;
    for (let k = 1; k < 8; k++) if (u8[i + k] !== P[k]) continue outer;
    let j = i + 8, name = "";
    while (j < u8.length && /[A-Za-z0-9]/.test(String.fromCharCode(u8[j])) && name.length < 22) name += String.fromCharCode(u8[j++]);
    if (name.length >= 3 && u8[j] === 59) {
      device = name;
      break;
    }
  }
  return {
    device,
    version: str(0x30, 32),
    time: str(0x70, 16),
    date: str(0x80, 16),
    size: u8.length,
  };
}
const built = (date, time) => (date ? `${date}, ${time.slice(0, 5)}` : "unknown");
// "2.0.0, built Dec 20 2026, 13:05" once the firmware carries a release
// version (version.txt); older builds carried a git hash: date only.
const fwName = (i) => (/^\d+\.\d+\.\d+(-(alpha|beta)\.\d+|-dev)?$/.test(i.version || "") ? `${i.version}, built ` : "") + built(i.date, i.time);

// ---------------------------------------------------------------- serial lines
class Link {
  constructor(port) {
    this.port = port;
    this.buf = "";
    this.waiters = [];
    this.backlog = []; // lines nobody was waiting for yet (two can arrive in one read)
    this.alive = false;
    this.onLine = null; // every line, for the live monitor
    this.onLost = null; // the port went away by itself
    this.closing = false;
  }
  async open() {
    await this.port.open({ baudRate: 115200, bufferSize: 65536 });
    // Both lines released: on the Bridge they drive the auto-reset circuit,
    // on the Phone's own USB they can reset the chip. Chrome opens with both
    // asserted and, given both in one call, drops DTR first; DTR low with RTS
    // still high is exactly esptool's "hold EN low" = a reset. So RTS first
    // (DTR high + RTS low only pulls IO0, harmless while running), then DTR.
    try {
      await this.port.setSignals({ requestToSend: false });
      await this.port.setSignals({ dataTerminalReady: false });
    } catch {}
    this.writer = this.port.writable.getWriter();
    this.alive = true;
    this.loop = this.readLoop();
  }
  async readLoop() {
    const dec = new TextDecoder();
    // A garbled byte or a full buffer ends the stream, but the port gives a
    // new one: go on with that. Without one, the port itself is gone.
    while (!this.closing && this.port.readable) {
      try {
        this.reader = this.port.readable.getReader();
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          this.feed(dec.decode(value, { stream: true }));
        }
      } catch (e) {
        log("(serial: " + e.message + ")");
        await sleep(20);
      } finally {
        try { this.reader.releaseLock(); } catch {}
      }
    }
    this.alive = false;
    for (const w of this.waiters.splice(0)) w.reject(new Error("lost"));
    if (!this.closing) this.onLost?.();
  }
  feed(t) {
    this.buf += t;
    let i;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r/g, "");
      this.buf = this.buf.slice(i + 1);
      try {
        this.onLine?.(line);
      } catch (e) {
        log("(page error: " + e.message + ")"); // one bad line mustn't stop the rest
      }
      // Live monitor status lines (4 a second) stay out of the log.
      if (/BUS [0-9A-F]{18,}/i.test(line) || /^VOX [A-Za-z0-9+/=]{16,}/.test(line)) continue;
      if (line.trim()) log("‹ " + line);
      let taken = false;
      for (const w of this.waiters.slice()) {
        const m = line.match(w.re);
        if (m) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          clearTimeout(w.timer);
          w.resolve(m);
          taken = true;
          break;
        }
      }
      if (!taken) {
        this.backlog.push(line);
        if (this.backlog.length > 200) this.backlog.shift();
      }
    }
  }
  waitFor(re, ms) {
    return new Promise((resolve, reject) => {
      for (let i = 0; i < this.backlog.length; i++) {
        const m = this.backlog[i].match(re);
        if (m) {
          this.backlog.splice(0, i + 1);
          return resolve(m);
        }
      }
      if (!this.alive) return reject(new Error("lost"));
      const w = { re, resolve, reject };
      w.timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        reject(new Error("timeout"));
      }, ms);
      this.waiters.push(w);
    });
  }
  async send(text) {
    if (text.trim()) log("› " + text.trim());
    this.backlog = []; // answers to anything before this are stale
    await this.writer.write(new TextEncoder().encode(text));
  }
  async sendBytes(u8) {
    await this.writer.write(u8);
  }
  async close() {
    this.closing = true;
    try { await this.reader?.cancel(); } catch {}
    try { this.writer?.releaseLock(); } catch {}
    try { await this.loop; } catch {}
    try { await this.port.close(); } catch {}
    this.alive = false;
  }
}

function parseInfo(line) {
  const o = {};
  for (const m of line.matchAll(/(\w+)=(.*?)(?= \w+=|$)/g)) o[m[1]] = m[2].trim();
  return o;
}

// Asks the running firmware who it is; retries while it boots.
async function askInfo(link, tries = 5) {
  for (let i = 0; i < tries; i++) {
    try {
      await link.send("\r");
      await sleep(150);
      await link.send("fwinfo\r");
      const m = await link.waitFor(/FWINFO (.*)$/, 1800);
      return parseInfo(m[1]);
    } catch (e) {
      if (e.message === "lost") throw e;
    }
  }
  return null;
}

// Sets the unit's clock from this computer (UTC). The boards have no
// battery-backed clock, so it's lost in ship mode; every connect sets it.
// Firmware from before the clock answers "unknown command", which is fine.
async function setClock(l) {
  try {
    await l.send(`time set ${Math.floor(Date.now() / 1000)}\r`);
    await l.waitFor(/TIME |unknown command/, 1500);
  } catch {}
}

// The name someone gave the unit, "" = none or firmware from before names.
async function askName(l) {
  try {
    await l.send("name\r");
    return (await l.waitFor(/^\s*NAME(?: (.*?))?\s*$|unknown command/, 1500))[1] || "";
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- state
let manifest = null, manifestUrl = new URL("manifest.json", location.href);
let link = null, info = null, image = null, imageInfo = null, prompts = null, busy = false, connected = false;
let unitName = ""; // of the connected unit
let mon = null; // live monitor (monitor.js)
let v1 = null;  // the Echo Phone V1 on a UPDI adapter, if there is one (phone-v1.js)
function useLink(l) {
  link = l;
  if (!l) return;
  l.onLine = (line) => mon?.onLine(line);
  l.onLost = () => link === l && dropped();
}

async function loadManifest() {
  try {
    const r = await fetch(manifestUrl, { cache: "no-store" });
    if (!r.ok) throw new Error(r.status);
    manifest = await r.json();
  } catch (e) {
    manifest = { devices: {} };
    log("(no manifest.json: " + e.message + "; only files from this computer)");
  }
}
const releasesFor = (dev) => manifest?.devices?.[dev]?.releases || [];
// Newest first. Latest = the newest normal release; a beta is offered
// beside it only while it's newer than that (Sam, 2026-12-20).
const latestFor = (dev) => releasesFor(dev).find((r) => !r.beta);
const betaFor = (dev) => {
  const rel = releasesFor(dev), i = rel.findIndex((r) => !r.beta);
  return rel.slice(0, i < 0 ? rel.length : i).find((r) => r.beta);
};
async function fetchBin(path) {
  const r = await fetch(new URL(path, manifestUrl), { cache: "no-store" });
  if (!r.ok) throw new Error(`download failed (${r.status})`);
  return new Uint8Array(await r.arrayBuffer());
}

function setStep(n, doneUpTo) {
  for (let i = 1; i <= 3; i++) {
    const s = $("s" + i);
    s.classList.toggle("active", i === n);
    s.classList.toggle("done", i <= doneUpTo);
    s.classList.toggle("off", i > n);
  }
}

const idSpans = (i) => idFacts(i).map(([k, v]) => `<span>${esc(k)} <b>${esc(v)}</b></span>`).join("");
// The serial list on the Hardware ID tab keeps the firmware of a unit with an ID. Not
// while it's still proving itself: it may go back.
function noteFirmware() {
  const id = info && idOf(info);
  if (id && info.state !== "pending") mon?.unitSeen(id.type, id.serial, fwName(info));
}
function showDevice() {
  const dev = boardOf(info), d = { name: unitTitle(info) };
  const pend = info.state === "pending";
  $("devbox").innerHTML = `<div class="dev">${deviceIcon(dev)}<div><b>${esc(d.name)}</b>
    <div class="kv"><span>Firmware <b>${esc(fwName(info))}</b></span><span>Slot <b>${esc(info.slot)}</b>${pend ? " (confirming)" : ""}</span><span>Room <b>${kb(+info.max || 0)}</b></span>${idSpans(info)}</div>${info.hwwait ? `<p class="msg bad">The firmware on it (${esc(devName(info.device))}) isn't for this board, so it hasn't started. Install the right one below.</p>` : ""}</div></div>`;
  drawUnitBar();
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------------------------------------------------------------- step 1
// Connection bar above the tabs (Sam, 2026-12-20): Connect / Disconnect
// from any tab, and what's on the cable.
function msg1(text, kind) {
  msg($("s1msg"), text, kind);
  msg($("u-msg"), kind === "ok" ? "" : text, kind);
}
function drawUnitBar() {
  if (v1?.on) {
    $("unitbar").classList.add("on");
    $("h-unit").innerHTML = v1.card();
    $("u-txt").innerHTML = `<b>${esc(v1.title)}</b><small>${esc(v1.text)}</small>`;
    $("u-connect").hidden = true;
    $("u-disconnect").hidden = false;
    $("u-disconnect").disabled = busy || v1.busy;
    return;
  }
  const on = !!(link?.alive && info);
  const d = on ? { name: unitTitle(info) } : null;
  $("unitbar").classList.toggle("on", on);
  $("m-id").innerHTML = on ? idSpans(info) : "";
  $("h-unit").innerHTML = on ? `<div class="dev">${deviceIcon(boardOf(info))}<div><b>${esc(d.name)}${unitName ? ` - ${esc(unitName)}` : ""}</b><div class="kv"><span>Firmware <b>${esc(fwName(info))}</b></span>${idSpans(info)}</div></div></div>` : "";
  $("u-txt").innerHTML = on
    ? `<b>${esc(d.name)}${unitName ? ` - ${esc(unitName)}` : ""}</b><small>${idOf(info) ? `${esc(sn(idOf(info).type, info.hwserial))}, firmware` : "Firmware"} ${esc(fwName(info))}${info.state === "pending" ? " (confirming)" : ""}</small>`
    : `<b>No unit connected</b><small>Plug it in, turn it on, then press Connect.</small>`;
  $("u-connect").hidden = on;
  $("u-disconnect").hidden = !on;
  $("u-disconnect").disabled = busy;
}

$("to-v1").onclick = (e) => {
  e.preventDefault();
  $("t-home").click();
  $("h-v1").scrollIntoView({ block: "center" });
};
// The same button for a V1 (Sam, 2027-01-01). true = there's one on this port.
async function connectV1(port, onlySerial) {
  if (!(await v1.connect(port, onlySerial))) return false;
  mon?.fitV1(true, v1.serial);
  msg1("Connected.", "ok");
  return true;
}

// For us, in the log: which adapter it was, and what it heard.
function adapterNote(port) {
  const { usbVendorId: v, usbProductId: p } = port.getInfo(), h = (n) => (n ?? 0).toString(16).padStart(4, "0");
  return `(nothing answers: USB ${h(v)}:${h(p)}${v1.heard ? `, ${v1.heard}` : ""})`;
}

async function connect() {
  if (busy) return;
  msg1("");
  let port;
  try {
    port = await navigator.serial.requestPort({ filters: FILTERS });
  } catch {
    return; // closed the picker
  }
  busy = true;
  $("u-connect").disabled = true;
  try {
    if (link) await link.close();
    link = info = null;
    unitName = "";
    // A V2 device has its own USB. On any other adapter there may be a V1, or a V2's debug header.
    const own = [0x10c4, 0x303a].includes(port.getInfo().usbVendorId);
    if (!own) {
      msg1("Looking for an Echo Phone V1…");
      if (await connectV1(port)) return;
    }
    useLink(new Link(port));
    msg1("Talking to the unit…");
    await link.open();
    info = await askInfo(link, own ? 5 : 3);
    if (!info) {
      await link.close();
      link = null;
      if (!own) log(adapterNote(port));
      if (!own) return msg1("Nothing answers on this adapter. Is it the UPDI adapter? Then something holds its wire down: check that the phone's battery is in and the cable is all the way in K2. Is it a serial adapter on the header inside the case? A V1 then needs firmware 1.2.0 or later, a V2 its debug port switched on. Or try the RX and TX wires the other way round.", "bad");
      // The same USB chip is on serial adapters too.
      if (port.getInfo().usbVendorId === 0x10c4 && (await connectV1(port, true))) return;
      msg1("No answer. Make sure the unit is on (press a button to wake it) and try again. A unit that has never had this updater needs one Recovery install (below).", "bad");
      return;
    }
    if (onlyIds(info)) {
      showDevice();
      noteFirmware();
      return msg1("Dev board connected. It only does the Hardware ID tab.", "ok");
    }
    if (!DEVICES[boardOf(info)]) {
      msg1(idOf(info) ? `This is an ${idName(idOf(info))}. This page has no firmware for it yet.` : info.hwwait ? "The firmware on this unit is for a different ESP32 module, and the board has no hardware ID that says which one it needs. Use the Recovery install on the Update tab." : `This unit reports "${info.device}", which this page doesn't know.`, "bad");
      return;
    }
    await setClock(link);
    unitName = await askName(link);
    showDevice();
    if (info.next === "none") {
      msg1("This unit still has the old flash layout with only one firmware slot. Do one Recovery install (below); after that, updates work from here.", "note");
      return;
    }
    msg1("Connected.", "ok");
    setStep(2, 1);
    buildChoices();
    connected = true;
    mon?.onConnected();
    noteFirmware();
  } catch (e) {
    if (!link) return msg1(e.message, "bad"); // the V1's words
    msg1("Couldn't open the port: " + e.message + ". Another Echo Chamber tab, or a program such as PlatformIO's serial monitor, may have it open. Disconnect it there and try again.", "bad");
  } finally {
    busy = false;
    $("u-connect").disabled = false;
    drawUnitBar();
  }
}

async function disconnect() {
  if (busy || v1?.busy) return;
  if (v1?.on) {
    await v1.disconnect();
    mon?.fitV1(false);
    msg1("");
    return drawUnitBar();
  }
  connected = false;
  mon?.onDisconnected();
  if (link) await link.close();
  link = info = image = imageInfo = prompts = null;
  $("devbox").innerHTML = "";
  $("choices").innerHTML = "";
  $("install").disabled = true;
  msg1("");
  drawUnitBar();
  msg($("s2msg"), "");
  setStep(1, 0);
}

// The USB connection went away by itself: say so.
async function dropped() {
  if (busy || !link) return;
  const was = connected;
  await disconnect();
  if (was) msg1(`The USB connection to the unit dropped at ${new Date().toTimeString().slice(0, 8)}.`, "bad");
}

// ---------------------------------------------------------------- step 2
function buildChoices() {
  const dev = boardOf(info), latest = latestFor(dev), beta = betaFor(dev);
  let h = "";
  if (latest)
    h += `<label class="opt"><input type="radio" name="src" value="latest" checked><span><b>Latest: ${esc(latest.version)}</b><small>${esc(latest.notes || "")}</small></span></label>`;
  if (beta)
    h += `<label class="opt"><input type="radio" name="src" value="beta" ${latest ? "" : "checked"}><span><b>${/-alpha/.test(beta.version) ? "Alpha" : "Beta"}: ${esc(beta.version)}</b><small>For testing. ${esc(beta.notes || "")}</small></span></label>`;
  h += `<label class="opt"><input type="radio" name="src" value="file" ${latest || beta ? "" : "checked"}><span><b>A file from this computer</b><small>The firmware.bin from a PlatformIO build (.pio/build/${esc(dev)}/firmware.bin).</small><input type="file" id="file" accept=".bin"></span></label>`;
  $("choices").innerHTML = h;
  for (const r of document.querySelectorAll("input[name=src]")) r.addEventListener("change", pick);
  $("file").addEventListener("change", pick);
  pick();
}

async function pick() {
  image = imageInfo = prompts = null;
  $("install").disabled = true;
  const src = document.querySelector("input[name=src]:checked")?.value;
  let data;
  try {
    if (src === "latest" || src === "beta") {
      const rel = src === "beta" ? betaFor(boardOf(info)) : latestFor(boardOf(info));
      if (rel.prompts && !+info.promptsmax)
        return msg($("s2msg"), "This release keeps the voice prompts in their own flash area, which this unit doesn't have yet (its flash layout is older). Use \"Recovery: full install\" below once; after that normal updates work.", "bad");
      msg($("s2msg"), "Downloading…");
      data = await fetchBin(rel.app);
      if (rel.prompts && rel.promptsCrc && (info.prompts || "").toLowerCase() !== rel.promptsCrc.toLowerCase())
        prompts = await fetchBin(rel.prompts);
    } else {
      const f = $("file").files[0];
      if (!f) return msg($("s2msg"), "Pick the .bin file.");
      data = new Uint8Array(await f.arrayBuffer());
    }
  } catch (e) {
    return msg($("s2msg"), "Couldn't get the firmware: " + e.message, "bad");
  }
  const p = parseImage(data);
  if (p.error) return msg($("s2msg"), p.error, "bad");
  if (!p.device) return msg($("s2msg"), "This firmware has no device tag, so it's from before the updater existed. Use a newer build.", "bad");
  if (p.device !== boardOf(info))
    return msg($("s2msg"), `This firmware is for the ${DEVICES[p.device]?.name || p.device}, but the connected unit is an ${devName(boardOf(info))}.`, "bad");
  if (p.size > +info.max) return msg($("s2msg"), `Too big: ${kb(p.size)}, the slot holds ${kb(+info.max)}.`, "bad");
  image = data;
  imageInfo = p;
  const same = p.date === info.date && p.time === info.time;
  msg($("s2msg"), `${DEVICES[p.device].name} firmware ${fwName(p)}, ${kb(p.size)}.` + (prompts ? ` New voice prompts too (${kb(prompts.length)}).` : "") + (same && !prompts ? " This is the same build the unit already has." : ""), same && !prompts ? "note" : "ok");
  $("install").disabled = false;
  setStep(3, 2);
}

// ---------------------------------------------------------------- step 3
// Sends one image with the unit's chunk protocol (fw_update.h): `<cmd> <size>
// <crc>`, then chunk by chunk, each acknowledged. Returns the UPD DONE text.
async function sendImage(cmd, data, t0) {
  const bar = $("barfill");
  await link.send(`${cmd} ${data.length} ${crc32(data).toString(16)}\r`);
  const r = await link.waitFor(/UPD (READY|ERR) ?(.*)$/, 15000);
  if (r[1] === "ERR") throw new Error(r[2]);
  const chunk = parseInt(r[2]) || 4096;
  for (let off = 0; off < data.length; off += chunk) {
    await link.sendBytes(data.subarray(off, Math.min(off + chunk, data.length)));
    const a = await link.waitFor(/UPD (OK|ERR) ?(.*)$/, 20000);
    if (a[1] === "ERR") throw new Error(a[2]);
    const done = +a[2];
    bar.style.width = ((done / data.length) * 100).toFixed(1) + "%";
    const secs = (performance.now() - t0) / 1000;
    $("progtxt").textContent = `${kb(done)} of ${kb(data.length)}`;
    const left = done ? (secs / done) * (data.length - done) : 0;
    $("progeta").textContent = left > 1 ? `about ${Math.ceil(left)} s left` : "";
  }
  const fin = await link.waitFor(/UPD (DONE|ERR) ?(.*)$/, 30000);
  if (fin[1] === "ERR") throw new Error(fin[2]);
  return fin[2];
}

async function install() {
  if (busy || !image || !link) return;
  busy = true;
  await mon?.stopForUpdate();
  $("install").disabled = true;
  drawUnitBar();
  const prevSlot = info.slot, target = info.next;
  const t0 = performance.now();
  try {
    // Voice prompts live in their own flash partition (Sam, 2026-12-18):
    // send them first, only when the unit's differ from the release's.
    if (prompts) {
      msg($("s3msg"), "Sending the voice prompts…");
      const pd = await sendImage("fwprompts", prompts, t0);
      log(`(voice prompts written: ${pd})`);
    }
    msg($("s3msg"), "Sending…");
    await sendImage("fwupdate", image, performance.now());
    $("progtxt").textContent = "Written and checked";
    $("progeta").textContent = "";
    msg($("s3msg"), "Restarting the unit on the new firmware…");
    await link.close();
    info = await reconnect();
    if (!info) throw new Error("the unit didn't come back on the cable. Unplug it, plug it in again and Connect: it will be on the new firmware, or back on the old one if the new one failed.");
    showDevice();
    if (info.slot !== target) {
      msg($("s3msg"), `The new firmware didn't pass its start-up check, so the unit went back to its previous firmware (${fwName(info)}). Nothing is broken. The log below shows what it printed.`, "bad");
      return;
    }
    for (let s = CONFIRM_S + 3; s > 0; s--) {
      msg($("s3msg"), `New firmware is running. It confirms itself after ${CONFIRM_S} s of running fine: ${s} s…`);
      await sleep(1000);
      if (!link?.alive) break;
    }
    const after = link?.alive ? await askInfo(link) : await reconnect();
    if (after) info = after;
    showDevice();
    noteFirmware();
    if (info.slot === target && info.state === "valid") {
      msg($("s3msg"), `Done. The ${devName(info.device)} is running firmware ${fwName(info)}. You can unplug it.`, "ok");
      setStep(3, 3);
    } else if (info.slot === prevSlot) {
      msg($("s3msg"), "The new firmware stopped during its first run, so the unit went back to the previous firmware. Nothing is broken; the log below shows what happened.", "bad");
    } else {
      msg($("s3msg"), `Installed, state "${info.state}". Leave it on for a minute so it can confirm itself.`, "note");
    }
  } catch (e) {
    msg($("s3msg"), "Update stopped: " + e.message + ". The unit keeps its current firmware. Try again.", "bad");
    log("(install error: " + e.message + ")");
  } finally {
    busy = false;
    $("install").disabled = !image;
    drawUnitBar();
  }
}

// After a restart: the Phone's USB port goes away and comes back; the
// Bridge's stays. Find our port again (no picker needed for a granted port).
async function reconnect() {
  const same = link?.port;
  const want = same?.getInfo() || {};
  const deadline = performance.now() + 30000;
  await sleep(1500);
  while (performance.now() < deadline) {
    // The same port first: a Bridge's USB serial chip stays plugged in while
    // the ESP32 restarts, and with two units on the cable another port with
    // the same chip is a different unit (Sam, 2026-12-20). Only when that
    // port has gone (the Phone's own USB comes back as a new port) try others.
    const all = await navigator.serial.getPorts();
    const ports = all.includes(same) ? [same] : all;
    for (const p of ports) {
      const i = p.getInfo();
      if (i.usbVendorId !== want.usbVendorId || i.usbProductId !== want.usbProductId) continue;
      try {
        const l = new Link(p);
        await l.open();
        const got = await askInfo(l, 6);
        if (got) {
          useLink(l);
          await setClock(l);
          return got;
        }
        await l.close();
      } catch {}
    }
    await sleep(1000);
  }
  return null;
}

// ---------------------------------------------------------------- recovery
let rloader = null, rtransport = null, rguess = "", rknown = false; // rknown: the board's own ID said so
async function rconnect() {
  if (busy) return;
  let port;
  try {
    port = await navigator.serial.requestPort({ filters: FILTERS });
  } catch {
    return;
  }
  busy = true;
  try {
    if (link) await disconnect();
    msg($("rmsg"), "Starting the chip's loader…");
    rtransport = new Transport(port, true);
    rloader = new ESPLoader({
      transport: rtransport,
      baudrate: 460800,
      romBaudrate: 115200,
      terminal: { clean() {}, writeLine: (s) => log(s), write: (s) => log(s) },
    });
    const chip = await rloader.main();
    if (!/ESP32-S3/.test(chip)) throw new Error(`found ${chip}, not an ESP32-S3`);
    const flashKb = await rloader.getFlashSize();
    const usb = port.getInfo();
    rguess = usb.usbVendorId === 0x10c4 || flashKb === 4096 ? "EchoBridgeV2" : flashKb === 16384 ? "EchoPhoneV2" : "";
    // The chip's loader can read the burned-in ID with no working firmware at all.
    const bytes = [];
    for (let i = 0; i < 8; i++) {
      const w = await rloader.readReg(EFUSE_USER_DATA + 4 * i);
      for (let k = 0; k < 4; k++) bytes.push((w >>> (8 * k)) & 255);
    }
    const id = decodeId(bytes), mb = psramMb(await rloader.readReg(EFUSE_PSRAM));
    rknown = id.state === "ok";
    if (rknown) {
      rguess = fileFor(id);
      if (!rguess) throw new Error(`this is an ${idName(id)}, and this page has no firmware for it yet`);
      if (mb && mb !== DEVICES[rguess].psramMb) throw new Error(`its ID says ${idName(id)}, but it has a different ESP32 module than that board`);
      $("rdevice").value = rguess;
    }
    if (!$("rdevice").value && rguess) $("rdevice").value = rguess;
    msg($("rmsg"), `Found an ESP32-S3 with ${flashKb / 1024} MB flash` + (rknown ? `. Its hardware ID says ${idName(id)}, serial ${sn(id.type, id.serial)}.` : rguess ? `: looks like an ${DEVICES[rguess].name}.` : ". Pick the device."), "ok");
    $("rinstall").disabled = false;
  } catch (e) {
    msg($("rmsg"), "Couldn't start the loader: " + e.message + ". Echo Phone: unplug, hold Talk, plug in, let go, try again.", "bad");
    try { await rtransport?.disconnect(); } catch {}
    rloader = null;
  } finally {
    busy = false;
  }
}

async function rinstall() {
  if (busy || !rloader) return;
  const dev = $("rdevice").value || rguess;
  if (!dev) return msg($("rmsg"), "Pick the device first.", "bad");
  if (rguess && dev !== rguess)
    return msg($("rmsg"), `This unit ${rknown ? "is" : "looks like"} an ${DEVICES[rguess].name} (${rknown ? "its hardware ID" : "USB chip and flash size"}), not an ${DEVICES[dev].name}. Pick ${DEVICES[rguess].name}.`, "bad");
  const rel = latestFor(dev) || releasesFor(dev)[0];
  if (!rel?.bootloader || !rel?.partitions) return msg($("rmsg"), `No recovery files for the ${DEVICES[dev].name} on this site yet.`, "bad");
  busy = true;
  $("rinstall").disabled = true;
  try {
    msg($("rmsg"), "Downloading…");
    const [boot, parts, app, voice] = await Promise.all([fetchBin(rel.bootloader), fetchBin(rel.partitions), fetchBin(rel.app), rel.prompts ? fetchBin(rel.prompts) : null]);
    const p = parseImage(app);
    if (p.error || p.device !== dev) throw new Error("the release's app image doesn't match the device");
    msg($("rmsg"), "Erasing and writing (about a minute)…");
    const files = [
      { data: boot, address: 0x0 },
      { data: parts, address: 0x8000 },
      { data: app, address: 0x10000 },
    ];
    if (voice) files.push({ data: voice, address: PROMPTS_ADDR });  // partitions.csv "prompts"
    const sizes = files.map((f) => f.data.length);
    const total = sizes.reduce((a, b) => a + b, 0);
    await rloader.writeFlash({
      fileArray: files.map((f) => ({ data: rloader.ui8ToBstr(f.data), address: f.address })),
      flashSize: "keep",
      flashMode: "keep",
      flashFreq: "keep",
      eraseAll: true,
      compress: true,
      reportProgress: (i, written, n) => {
        const before = sizes.slice(0, i).reduce((a, b) => a + b, 0);
        const frac = (before + (written / n) * sizes[i]) / total;
        $("rbar").style.width = (frac * 100).toFixed(1) + "%";
        $("rprog").textContent = `${Math.round(frac * 100)}%`;
      },
    });
    await rloader.after("hard_reset");
    await rtransport.disconnect();
    rloader = null;
    msg($("rmsg"), `Done: ${DEVICES[dev].name} firmware ${rel.version} installed. If it doesn't start by itself, unplug and plug it in again. From now on, use the normal update above.`, "ok");
  } catch (e) {
    msg($("rmsg"), "Recovery stopped: " + e.message + ". Unplug, plug in again and repeat recovery.", "bad");
  } finally {
    busy = false;
    $("rinstall").disabled = !rloader;
  }
}

// ---------------------------------------------------------------- start
if (!("serial" in navigator)) {
  $("nosupport").hidden = false;
  for (const b of ["u-connect", "rconnect"]) $(b).disabled = true;
}
$("u-connect").addEventListener("click", () => connect());
// Through the monitor so a live view is stopped first.
$("u-disconnect").addEventListener("click", async () => {
  await mon?.disconnectAll();
  if (link) await disconnect();  // e.g. a unit that still needs a recovery install
});
$("install").addEventListener("click", install);
$("rconnect").addEventListener("click", rconnect);
$("rinstall").addEventListener("click", rinstall);
navigator.serial?.addEventListener("disconnect", (e) => {
  if (v1?.on && e.target === v1.port) v1.unplugged();
  if (link && e.target === link.port) dropped();
});
mon = initMonitor({
  connect: () => connect(),
  disconnect,
  busy: () => busy,
  named: (name) => ((unitName = name), drawUnitBar()),
  // The ID just burned: the unit only says it in fwinfo, asked at connect.
  firmware: () => (info && info.state !== "pending" ? fwName(info) : ""),
  gotId: (a) => {
    if (!info) return;
    Object.assign(info, { hw: a.device, hwrev: a.rev + (+a.variant || ""), hwserial: a.serial, hwdate: a.date, hwbatch: a.batch });
    showDevice();
  },
  current: () => ((connected || (info && onlyIds(info))) && link?.alive && info ? { link, info } : null),
});
// The connect bar looks different while it's stuck at the top (.unitbar.stuck).
const barStuck = () => $("unitbar").classList.toggle("stuck", scrollY > 0 && $("unitbar").getBoundingClientRect().top <= 0);
addEventListener("scroll", barStuck, { passive: true });
addEventListener("resize", barStuck);
v1 = initPhoneV1(log, {
  changed: () => drawUnitBar(),
  reading: (f) => busy && msg1(`Reading the Echo Phone V1… ${Math.round(100 * f)} %`),
  seen: (serial, version) => mon.unitSeen("phone", serial, version),
  gone: (why) => {
    mon.fitV1(false);
    drawUnitBar();
    msg1(`The adapter was unplugged at ${new Date().toTimeString().slice(0, 8)}.${why ? ` ${why.replace(" Check the cable and press Install again.", "")} Plug it back in and press Connect.` : ""}`, "bad");
  },
});
initTestV1(log, v1);
loadManifest();
