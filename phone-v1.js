// "Echo Phone V1" on the Update tab. That phone has no USB: its ATtiny1616 is programmed
// over one wire with a UPDI adapter (updi.js). Its firmware comes from its own repository,
// schwghrt/EchoPhone, whose tools/release.py puts the files and their list in v1/ here.
//
// The phone's firmware stands still while the chip is open, so each button opens it, does
// its job and lets it go again. Nothing stays connected in between.
import { BAUD, OSC_20MHZ, Updi, Wire, firmwareTag, isBlank, parseFirmware, sameBytes } from "./updi.js";
import { deviceIcon } from "./icons.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// The CH340 on Adafruit's UPDI Friend, and other makers' adapters.
const FILTERS = [{ usbVendorId: 0x1a86 }, { usbVendorId: 0x0403 }, { usbVendorId: 0x067b }];
const LIST = new URL("v1/manifest.json", location.href);

export function initPhoneV1(log) {
  let port = null, onChip = null, releases = [], image = null, busy = false;

  const msg = (text, kind = "") => {
    $("v1-msg").className = "msg " + kind;
    $("v1-msg").textContent = text;
  };
  const progress = (what, from, to) => (f) => {
    $("v1-bar").style.width = (100 * (from + (to - from) * f)).toFixed(1) + "%";
    $("v1-prog").textContent = what;
  };
  const named = (t) => (t ? `${t.version}, for revision ${t.rev}` : "1.1.1 or older (it doesn't say)");

  // Opens the chip, does the job, lets the phone run again whatever happened.
  async function withChip(job) {
    const wire = new Wire(port), u = new Updi(wire, log);
    await wire.open(BAUD);
    let open = false;
    try {
      await u.connect();
      open = true;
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
        : /^(no answer|the signal)/.test(e.message) ? "The phone doesn't answer. Is its battery in, and the cable all the way in the K2 connector?"
        : e.message[0].toUpperCase() + e.message.slice(1) + ".";
      msg(why, "bad");
    } finally {
      busy = false;
      draw();
    }
  }
  function draw() {
    $("v1-connect").disabled = busy || !("serial" in navigator);
    $("v1-choose").hidden = !onChip;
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
      onChip = null;
      $("v1-dev").innerHTML = "";
      msg("Reading the phone…");
      let fuses;
      onChip = await withChip(async (u) => ((fuses = u.fuses), u.readFlash(progress("Reading", 0, 1))));
      $("v1-prog").textContent = "";
      $("v1-bar").style.width = "0";
      show();
      if ((fuses[2] & 3) !== OSC_20MHZ) return msg("This phone's chip is set to another clock speed than the firmware needs. Use Burn Bootloader in the Arduino IDE once, then come back.", "bad");
      msg("Connected.", "ok");
      const t = firmwareTag(onChip);
      if (t) $("v1-rev").value = t.rev;
      await pick();
    });
  }
  function show() {
    const t = firmwareTag(onChip);
    $("v1-dev").innerHTML = `<div class="dev">${deviceIcon("EchoPhoneV1")}<div><b>Echo Phone V1</b><div class="kv"><span>Firmware <b>${esc(isBlank(onChip) ? "none" : named(t))}</b></span></div></div></div>`;
  }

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
    const v = $("v1-ver").value, rev = $("v1-rev").value, file = v === "file", rel = releases[v];
    $("v1-file").hidden = !file;
    $("v1-revrow").hidden = file;
    const say = (text, kind = "") => (($("v1-pick").className = "msg " + kind), ($("v1-pick").textContent = text));
    try {
      let data;
      if (file) {
        const f = $("v1-file").files[0];
        if (!f) return say("Pick a .hex or .bin file.");
        data = new Uint8Array(await f.arrayBuffer());
      } else {
        if (!rev) return say("Pick the board's revision. It's in the serial list: V1.0.3 is A, V1.1.0 is B.");
        const r = await fetch(new URL(rel.files[rev], LIST));
        if (!r.ok) throw new Error(`download failed (${r.status})`);
        data = new Uint8Array(await r.arrayBuffer());
      }
      const d = parseFirmware(data), t = firmwareTag(d), now = onChip && firmwareTag(onChip);
      if (!file && (t?.rev !== rev || t?.version !== rel.version)) throw new Error("the file on this page isn't the one its list names");
      if ($("v1-ver").value !== v || $("v1-rev").value !== rev) return; // changed meanwhile
      image = d;
      const other = now && t && now.rev !== t.rev;
      const same = onChip && sameBytes(onChip.subarray(0, d.length), d) && isBlank(onChip.subarray(d.length));
      say((file ? `This file is ${named(t)}.` : rel.notes || "") + (other ? ` The phone now has firmware for revision ${now.rev}: check the board first.` : "") + (same ? " The phone already has exactly this." : ""), other ? "bad" : same || (file && !t) ? "note" : "");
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
    }).catch((e) => {
      // Before the first page nothing has changed yet.
      throw !started || /didn't keep/.test(e.message) ? e : new Error(`it stopped halfway: ${e.message}. The phone won't work until an install finishes. Check the cable and press Install again`);
    });
    $("v1-prog").textContent = "Written and checked";
    show();
    msg(`Done. The phone now has ${named(firmwareTag(onChip))}, and has restarted.`, "ok");
  });

  // The whole flash as it was read, to put back later with "A file from this computer".
  function save() {
    const t = firmwareTag(onChip), a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([onChip]));
    a.download = `echo-phone-v1-${t ? `${t.rev}-${t.version}` : "before-echo-chamber"}.bin`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  $("v1-connect").addEventListener("click", connect);
  $("v1-install").addEventListener("click", install);
  $("v1-save").addEventListener("click", save);
  for (const id of ["v1-ver", "v1-rev", "v1-file"]) $(id).addEventListener("change", pick);
  draw();
  loadList();
}
