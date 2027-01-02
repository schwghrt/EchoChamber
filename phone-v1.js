// "Echo Phone V1" on the Update tab. That phone has no USB: its ATtiny1616 is programmed
// over one wire with a UPDI adapter (updi.js). Its firmware comes from its own repository,
// schwghrt/EchoPhone, whose tools/release.py puts the files and their list in v1/ here.
//
// The phone's firmware stands still while the chip is open, so each button opens it, does
// its job and lets it go again. Nothing stays connected in between.
import { BAUD, OSC_20MHZ, Updi, Wire, firmwareTag, isBlank, parseFirmware, pastVersion, sameBytes } from "./updi.js";
import { decodeId, encodeId, idName, revName, sn } from "./hwid.js";
import { listRow } from "./boards.js";
import { deviceIcon } from "./icons.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// The CH340 on Adafruit's UPDI Friend, and other makers' adapters.
export const FILTERS = [{ usbVendorId: 0x1a86 }, { usbVendorId: 0x0403 }, { usbVendorId: 0x067b }];
const LIST = new URL("v1/manifest.json", location.href), PAST = new URL("v1/past.json", location.href);
const day = (d) => new Date(d + "T12:00").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });

// What the firmware on a phone is, from its flash: its tag, or what pastVersion() says.
export async function identify(flash, log) {
  const t = firmwareTag(flash);
  if (t || isBlank(flash)) return t;
  try {
    const r = await fetch(PAST);
    if (!r.ok) throw new Error(r.status);
    return await pastVersion(flash, await r.json());
  } catch (e) {
    log("(can't compare with older Echo Phone V1 firmware: " + e.message + ")");
    return null;
  }
}
export function named(t) {
  if (!t) return "a version this page doesn't know";
  const what = t.version || (t.like ? `not exactly a release, closest to ${t.like.join(" or ")}` : `from ${day(t.date)}, between ${t.after} and ${t.before}`);
  return what + (t.rev ? `, for revision ${t.rev}` : "");
}

export function initPhoneV1(log) {
  let port = null, onChip = null, releases = [], image = null, busy = false;
  let chip = null;  // the connected chip's factory number
  let label = null; // its ID label, decoded (hwid.js), null = none
  let known = null; // what the firmware on it is: its tag, or its name from pastVersion()

  const msg = (text, kind = "") => {
    $("v1-msg").className = "msg " + kind;
    $("v1-msg").textContent = text;
  };
  const progress = (what, from, to) => (f) => {
    $("v1-bar").style.width = (100 * (from + (to - from) * f)).toFixed(1) + "%";
    $("v1-prog").textContent = what;
  };
  const unit = () => (label ? `Echo Phone V1 ${sn(label.serial)}` : "The phone");
  const board = () => label?.rev || $("v1-rev").value;

  // Opens the chip, does the job, lets the phone run again whatever happened.
  async function withChip(job, first = false) {
    const wire = new Wire(port), u = new Updi(wire, log);
    await wire.open(BAUD);
    let open = false;
    try {
      await u.connect();
      open = true;
      if (!first && u.serial !== chip) throw new Error("this is another phone now. Press Connect first");
      return await job(u);
    } finally {
      if (open) await u.release().catch(() => {});
      await wire.close();
    }
  }
  async function run(job) {
    if (busy) return;
    busy = true;
    draw();
    try {
      await job();
    } catch (e) {
      log("(Echo Phone V1: " + e.message + ")");
      const why = /open serial port|open the port|already open/i.test(e.message) ? "The adapter's port can't be opened. Close any other program that uses it, such as the Arduino IDE."
        : /^(no answer|the signal)/.test(e.message) ? "The phone doesn't answer. Is its battery in, and the cable all the way in the K2 connector? On the oldest boards the resistor in the programming line has to be 100 ohms, not 1k."
        : e.message[0].toUpperCase() + e.message.slice(1) + ".";
      msg(why, "bad");
    } finally {
      busy = false;
      draw();
    }
  }
  function draw() {
    $("v1-connect").disabled = busy || !("serial" in navigator);
    $("v1-choose").hidden = $("v1-label").hidden = !onChip;
    $("v1-write").disabled = busy || !onChip;
    $("v1-install").disabled = busy || !onChip || !image;
    $("v1-save").disabled = busy || !onChip || isBlank(onChip);
  }

  async function connect() {
    if (busy) return;
    try {
      port = await navigator.serial.requestPort({ filters: FILTERS });
    } catch {
      return; // closed the picker
    }
    await run(async () => {
      onChip = label = known = null;
      $("v1-dev").innerHTML = "";
      msg("Reading the phone…");
      let fuses, row;
      const flash = await withChip(async (u) => {
        fuses = u.fuses;
        chip = u.serial;
        row = await u.readUserRow();
        return u.readFlash(progress("Reading", 0, 1));
      }, true);
      known = await identify(flash, log);
      onChip = flash;
      gotLabel(row);
      $("v1-prog").textContent = "";
      $("v1-bar").style.width = "0";
      show();
      if ((fuses[2] & 3) !== OSC_20MHZ) return msg("This phone's chip is set to another clock speed than the firmware needs. Use Burn Bootloader in the Arduino IDE once, then come back.", "bad");
      msg("The phone answers. This page only holds it while it reads or writes, so you can unplug the cable whenever no bar is moving.", "ok");
      $("v1-rev").value = known?.rev || "";
      await pick();
    });
  }
  function show() {
    const facts = [...(label ? [["Serial", sn(label.serial)], ["PCB revision", revName(label.rev, label.variant)], ...(label.date ? [["MFG date", label.date]] : [])] : []), ["Firmware", isBlank(onChip) ? "none" : named(known)]];
    $("v1-dev").innerHTML = `<div class="dev">${deviceIcon("EchoPhoneV1")}<div><b>${esc(label ? idName(label) : "Echo Phone V1")}</b><div class="kv">${facts.map(([k, v]) => `<span>${k} <b>${esc(v)}</b></span>`).join("")}</div></div></div>`;
  }

  // ---------------------------------------------------------------- the ID label
  function gotLabel(row) {
    const id = decodeId(Array.from(row));
    label = id.state === "ok" ? id : null;
    $("v1-lsum").textContent = label ? "Change the ID label" : "Give this phone an ID label";
    filling = null;
    $("v1-sn").value = label ? sn(label.serial) : "";
    $("v1-lrev").value = label?.rev || "";
    $("v1-var").value = label?.variant || 0;
    $("v1-date").value = label?.date || "";
    labelMsg(id.state === "bad" ? "There's something in the label's place that isn't one. Writing a label replaces it." : "", "bad");
  }
  const labelMsg = (text, kind = "") => (($("v1-lmsg").className = "msg " + kind), ($("v1-lmsg").textContent = text));
  const serial = () => $("v1-sn").value.trim().replace(/^(SN)?\s*0*/i, "");
  // Typing the number fills in the rest from the serial list, in a browser that has it.
  let filling = null; // its promise, true = this number is another kind of phone
  async function fromList() {
    const n = serial();
    labelMsg("");
    if (!/^\d+$/.test(n)) return;
    try {
      const row = await listRow("phone", n);
      if (n !== serial()) return; // typed on meanwhile
      if (row === null) return labelMsg("With the serial list's access token (Hardware ID tab) the rest fills itself in.");
      if (!row) return labelMsg(`${sn(n)} isn't in the serial list yet.`, "note");
      if (+row.version !== 1) return labelMsg(`The serial list has ${sn(n)} as an Echo Phone V${row.version}, not a V1.`, "bad"), true;
      $("v1-lrev").value = row.rev;
      $("v1-var").value = row.variant || 0;
      $("v1-date").value = row.date;
      labelMsg("Filled in from the serial list.");
    } catch (e) {
      labelMsg(`The serial list can't be read: ${e.message}. Fill in the rest yourself.`, "note");
    }
  }
  const write = (ev) => (ev.preventDefault(), run(async () => {
    if ((await filling) === true) throw new Error(`${sn(serial())} isn't a V1 phone in the serial list`);
    const bytes = encodeId({ type: "phone", version: 1, serial: serial(), rev: $("v1-lrev").value, variant: $("v1-var").value.trim(), date: $("v1-date").value });
    msg("Writing the label…");
    const row = await withChip(async (u) => (await u.writeUserRow(bytes), u.readUserRow()));
    if (!sameBytes(row.subarray(0, bytes.length), bytes)) throw new Error("the label doesn't read back right. Write it again");
    gotLabel(row);
    $("v1-label").open = false;
    show();
    await pick();
    msg(`Done. This phone is ${sn(label.serial)} now. Its firmware is unchanged.`, "ok");
  }));

  async function loadList() {
    try {
      const r = await fetch(LIST, { cache: "no-store" });
      if (!r.ok) throw new Error(r.status);
      releases = (await r.json()).releases || [];
    } catch (e) {
      log("(no list of Echo Phone V1 firmware: " + e.message + ")");
    }
    $("v1-ver").innerHTML = releases.map((r, i) => `<option value="${i}">${esc(r.version)}${r.beta ? " (test version)" : i === releases.findIndex((x) => !x.beta) ? " (latest)" : ""}</option>`).join("") + `<option value="file">A file from this computer</option>`;
    const latest = releases.findIndex((r) => !r.beta);
    $("v1-ver").value = releases.length ? String(Math.max(latest, 0)) : "file";
    // Ask for the newest now, so the page has them when it's opened with no internet.
    for (const f of Object.values(releases[Math.max(latest, 0)]?.files || {})) fetch(new URL(f, LIST)).catch(() => {});
  }

  // What Install would write, checked.
  async function pick() {
    image = null;
    draw();
    const v = $("v1-ver").value, rev = board(), file = v === "file", rel = releases[v];
    $("v1-file").hidden = !file;
    $("v1-revrow").hidden = file || !!label; // the label says it
    const say = (text, kind = "") => (($("v1-pick").className = "msg " + kind), ($("v1-pick").textContent = text));
    try {
      let data;
      if (file) {
        const f = $("v1-file").files[0];
        if (!f) return say("Pick a .hex or .bin file.");
        data = new Uint8Array(await f.arrayBuffer());
      } else {
        if (!rev) return say("Pick the board's revision. It's in the serial list: V1.0.3 is A, V1.1.0 is B.");
        if (!rel.files[rev]) return say(`There's no firmware here for a revision ${rev} board.`, "bad");
        const r = await fetch(new URL(rel.files[rev], LIST));
        if (!r.ok) throw new Error(`download failed (${r.status})`);
        data = new Uint8Array(await r.arrayBuffer());
      }
      const d = parseFirmware(data), t = file ? await identify(d, log) : firmwareTag(d);
      if (!file && (t?.rev !== rev || t?.version !== rel.version)) throw new Error("the file on this page isn't the one its list names");
      if ($("v1-ver").value !== v || board() !== rev) return; // changed meanwhile
      image = d;
      const other = !t?.rev ? "" : label ? (label.rev !== t.rev ? ` But the phone's label says revision ${label.rev}.` : "")
        : known?.rev && known.rev !== t.rev ? ` The phone now has firmware for revision ${known.rev}: check the board first.` : "";
      const same = onChip && sameBytes(onChip.subarray(0, d.length), d) && isBlank(onChip.subarray(d.length));
      const wrong = !other && label && known?.rev && known.rev !== label.rev ? ` The phone now has firmware for revision ${known.rev}, which isn't its board's.` : "";
      say((file ? `This file is ${named(t)}.` : (label ? `For revision ${label.rev}, as the label says. ` : "") + (rel.notes || "")) + other + wrong + (same ? " The phone already has exactly this." : ""), other ? "bad" : wrong || same || (file && !t) ? "note" : "");
    } catch (e) {
      say(e.message[0].toUpperCase() + e.message.slice(1) + ".", "bad");
    } finally {
      draw();
    }
  }

  const install = () => run(async () => {
    const data = image;
    msg("Installing. Keep the cable in.");
    let started = false;
    await withChip(async (u) => {
      started = true;
      const full = await u.writeFlash(data, progress("Writing", 0, 0.8));
      const back = await u.readFlash(progress("Checking", 0.8, 1));
      if (!sameBytes(back, full)) throw new Error("the phone didn't keep everything that was written. Press Install again");
      onChip = back;
      known = await identify(back, log);
    }).catch((e) => {
      // Before the first page nothing has changed yet.
      throw !started || /didn't keep/.test(e.message) ? e : new Error(`it stopped halfway: ${e.message}. The phone won't work until an install finishes. Check the cable and press Install again`);
    });
    $("v1-prog").textContent = "Written and checked";
    show();
    await pick();
    msg(`Done. ${unit()} now has ${known?.version || "this firmware"}, and has restarted.`, "ok");
  });

  // The whole flash as it was read, to put back later with "A file from this computer".
  function save() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([onChip]));
    a.download = ["echo-phone-v1", label && sn(label.serial), known?.version || "saved", known?.rev].filter(Boolean).join("-") + ".bin";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  $("v1-connect").addEventListener("click", connect);
  $("v1-install").addEventListener("click", install);
  $("v1-save").addEventListener("click", save);
  $("v1-idform").addEventListener("submit", write);
  $("v1-sn").addEventListener("change", () => (filling = fromList()));
  for (const id of ["v1-ver", "v1-rev", "v1-file"]) $(id).addEventListener("change", pick);
  draw();
  loadList();
}
