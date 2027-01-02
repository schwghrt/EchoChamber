// An Echo Phone V1, once Connect (flasher.js) has found one. That phone has no USB: its ATtiny1616
// is programmed over one wire with a UPDI adapter (updi.js). Or it's on the serial header inside the
// case, which can only look at it (link-v1.js). Its firmware comes from its own repository,
// schwghrt/EchoPhone, whose tools/release.py puts the files and their list in v1/ here.
//
// The phone's firmware stands still while the chip is open, so each button opens it, does
// its job and lets it go again. "Connected" means: this is the adapter, and what was on it.
import { BAUD, NAME, NAME_MAX, OSC_20MHZ, Updi, Wire, firmwareTag, isBlank, parseFirmware, pastVersion, rowName, sameBytes } from "./updi.js";
import { decodeId, encodeId, idName, revName, sn, typedSn } from "./hwid.js";
import { SerialLink } from "./link-v1.js";
import { labelWritten, listRow } from "./boards.js";
import { deviceIcon } from "./icons.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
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

export const PORT_TAKEN = "Something else has the adapter's port open: another Echo Chamber tab, or a program such as the Arduino IDE. Disconnect it there, then try again.";

// hooks: changed() = what it is or if it's busy, gone(why) = the adapter was unplugged, reading(f) =
// how far, seen(serial, version) = a phone with a label and its firmware.
export function initPhoneV1(log, hooks) {
  let port = null, serial = false, onChip = null, releases = [], image = null, busy = false, lost = false, on = false;
  let chip = null;  // the connected chip's factory number
  let label = null; // its ID label, decoded (hwid.js), null = none
  let name = "";    // what someone called it
  let known = null; // what the firmware on it is: its tag, or its name from pastVersion()

  const msg = (text, kind = "") => {
    $("v1-msg").className = "msg " + kind;
    $("v1-msg").textContent = text;
  };
  const progress = (what, from, to) => (f) => {
    $("v1-bar").style.width = (100 * (from + (to - from) * f)).toFixed(1) + "%";
    $("v1-prog").textContent = what;
  };
  const unit = () => (label ? `Echo Phone V1 ${sn("phone", label.serial)}` : "The phone");
  const board = () => label?.rev || $("v1-rev").value;

  // While a phone is connected the page keeps its adapter's port, like a V2's: other tabs and programs
  // can't take it, and the browser's tab shows it. Nothing is sent then. Each job opens the port its
  // own way, so it's let go just before (freePort) and taken again right after (keepPort).
  let kept = null, turn = Promise.resolve(); // one after the other
  function keepPort() {
    return (turn = turn.then(async () => {
      if (kept || !on || busy || lost) return;
      const p = port;
      try {
        await p.open({ baudRate: BAUD });
        kept = p;
      } catch (e) {
        log("(can't keep the adapter's port: " + e.message + ")");
      }
    }));
  }
  function freePort() {
    return (turn = turn.then(async () => {
      const p = kept;
      kept = null;
      await p?.close().catch(() => {});
    }));
  }

  // Opens the chip, does the job, lets the phone run again whatever happened.
  async function withChip(job, first = false) {
    const wire = new Wire(port), u = new Updi(wire, log);
    await freePort();
    await wire.open(BAUD);
    let open = false;
    try {
      await u.connect();
      open = true;
      if (!first && u.serial !== chip) throw new Error("this is another phone now. Press “Read it again” first");
      return await job(u);
    } finally {
      if (open) await u.release().catch(() => {});
      await wire.close();
    }
  }
  function explain(e) {
    log("(Echo Phone V1: " + e.message + ")");
    return /open serial port|open the port|already open/i.test(e.message) ? PORT_TAKEN
      : /^(no answer|the signal)/.test(e.message) ? (serial ? "The phone doesn't answer on the serial header. Is its battery in?" : "The phone doesn't answer. Is its battery in, the cable all the way in the K2 connector, and the ground wire good?")
      : e.message[0].toUpperCase() + e.message.slice(1) + ".";
  }
  // One thing at a time. An adapter that's unplugged meanwhile is noticed when it's over.
  function hold() {
    if (busy) return false;
    busy = true;
    draw();
    return true;
  }
  function letGo(why = "") {
    busy = false;
    if (lost) gone(why);
    keepPort();
    draw();
  }
  function gone(why) {
    forget();
    hooks.gone(why);
  }
  function forget() {
    freePort();
    port = onChip = label = known = chip = null;
    name = "";
    lost = serial = on = false;
    draw();
  }
  async function run(job, say = msg) {
    if (!hold()) return;
    let why;
    try {
      await job();
    } catch (e) {
      say((why = explain(e)), "bad");
    }
    letGo(why);
  }
  function draw() {
    $("v1-again").disabled = $("v1-write").disabled = $("v1-call").disabled = busy;
    $("v1-install").disabled = busy || !onChip || !image;
    $("v1-save").disabled = busy || !onChip || isBlank(onChip);
    hooks.changed();
  }

  // Everything there is to know about the phone on the adapter.
  async function readUpdi() {
    let fuses, row;
    const bar = progress("Reading", 0, 1);
    const flash = await withChip(async (u) => {
      fuses = u.fuses;
      chip = u.serial;
      row = await u.readUserRow();
      name = await u.readName();
      return u.readFlash((f) => (bar(f), hooks.reading(f)));
    }, true);
    known = await identify(flash, log);
    onChip = flash;
    gotLabel(row);
    $("v1-prog").textContent = "";
    $("v1-bar").style.width = "0";
    $("v1-rev").value = known?.rev || "";
    nameMsg("");
    msg((fuses[2] & 3) !== OSC_20MHZ ? "This phone's chip is set to another clock speed than the firmware needs. Use Burn Bootloader in the Arduino IDE once, then come back." : "", "bad");
  }
  // Without stopping it. Firmware that answers there has its tag near the start.
  async function readSerial() {
    const l = new SerialLink(port);
    await freePort();
    await l.open();
    try {
      gotLabel(await l.read(0x1300, 32));
      name = rowName(await l.read(NAME, NAME_MAX));
      known = firmwareTag(await l.read(0x8000, 1024));
    } finally {
      await l.w.close();
    }
    msg("");
  }
  async function found() {
    on = true;
    show();
    seen();
    if (!serial) await pick();
  }
  const seen = () => label && known?.version && hooks.seen(label.serial, known.version);

  // Is there a V1 on this port? false = no, and something else may be. An error = there's a UPDI
  // adapter, but no phone that answers.
  let heard = ""; // what a UPDI adapter that didn't hear itself got instead, to find out why from a screenshot
  async function connect(p, onlySerial = false) {
    if (!hold()) return false;
    port = p;
    serial = onlySerial;
    let is = false;
    heard = "";
    try {
      if (!serial) {
        try {
          await readUpdi();
          is = true;
        } catch (e) {
          // No echo, or not ours: a serial adapter, which has two wires.
          if (!/hear itself|garbled/.test(e.message)) throw new Error(explain(e));
          heard = e.heard || "";
        }
      }
      if (!is) {
        serial = true;
        is = await readSerial().then(() => true, () => false);
      }
      if (is) await found();
      return is;
    } finally {
      busy = false;
      if (is) letGo();
      else forget();
    }
  }
  const again = () => run(async () => {
    msg("Reading the phone…");
    await (serial ? readSerial() : readUpdi());
    await found();
    if (!$("v1-msg").textContent) msg("Read again.", "ok");
  });
  const facts = () => [...(label ? [["Serial", sn("phone", label.serial)], ["PCB revision", revName(label.rev, label.variant)], ...(label.date ? [["MFG date", label.date]] : [])] : []), ["Firmware", onChip && isBlank(onChip) ? "none" : named(known)]];
  const title = () => (label ? idName(label) : "Echo Phone V1") + (name ? ` - ${name}` : "");
  const card = () => `<div class="dev">${deviceIcon("EchoPhoneV1")}<div><b>${esc(title())}</b><div class="kv">${facts().map(([k, v]) => `<span>${k} <b>${esc(v)}</b></span>`).join("")}</div></div></div>`;
  function show() {
    $("v1-dev").innerHTML = card();
    $("v1-called").value = name;
    hooks.changed();
  }

  // ---------------------------------------------------------------- the ID label
  function gotLabel(row) {
    const id = decodeId(Array.from(row));
    label = id.state === "ok" ? id : null;
    $("v1-lsum").textContent = label ? "Change the ID label" : "Give this phone an ID label";
    filling = null;
    $("v1-sn").value = label ? sn("phone", label.serial) : "";
    $("v1-lrev").value = label?.rev || "";
    $("v1-var").value = label?.variant || 0;
    $("v1-date").value = label?.date || "";
    labelMsg(id.state === "bad" ? "There's something in the label's place that isn't one. Writing a label replaces it." : "", "bad");
  }
  const labelMsg = (text, kind = "") => (($("v1-lmsg").className = "msg " + kind), ($("v1-lmsg").textContent = text));
  const typed = () => typedSn("phone", $("v1-sn").value);
  // Typing the number fills in the rest from the serial list, in a browser that has it.
  let filling = null; // its promise, true = this number is another kind of phone
  async function fromList() {
    const n = typed();
    labelMsg("");
    if (!/^\d+$/.test(n)) return;
    try {
      const row = await listRow("phone", n);
      if (n !== typed()) return; // typed on meanwhile
      if (row === null) return labelMsg("With the serial list's access token, below, the rest fills itself in.");
      if (!row) return labelMsg(`${sn("phone", n)} isn't in the serial list yet.`, "note");
      if (+row.version !== 1) return labelMsg(`The serial list has ${sn("phone", n)} as an Echo Phone V${row.version}, not a V1.`, "bad"), true;
      $("v1-lrev").value = row.rev;
      $("v1-var").value = row.variant || 0;
      $("v1-date").value = row.date;
      labelMsg("Filled in from the serial list.");
    } catch (e) {
      labelMsg(`The serial list can't be read: ${e.message}. Fill in the rest yourself.`, "note");
    }
  }
  const write = (ev) => (ev.preventDefault(), run(async () => {
    if ((await filling) === true) throw new Error(`${sn("phone", typed())} isn't a V1 phone in the serial list`);
    const bytes = encodeId({ type: "phone", version: 1, serial: typed(), rev: $("v1-lrev").value, variant: $("v1-var").value.trim(), date: $("v1-date").value });
    labelMsg("Writing the label…");
    const row = await withChip(async (u) => (await u.writeUserRow(bytes), u.readUserRow()));
    if (!sameBytes(row.subarray(0, bytes.length), bytes)) throw new Error("the label doesn't read back right. Write it again");
    gotLabel(row);
    const inList = await labelWritten(label, known?.version).then((ok) => (ok ? "The serial list has it too." : "This browser doesn't have the serial list, so it isn't noted there."), (e) => `But the serial list couldn't be updated: ${e.message}.`);
    await found();
    labelMsg(`Done. This phone is ${sn("phone", label.serial)} now. Its firmware is unchanged. ${inList}`, /^But/.test(inList) ? "note" : "ok");
  }, labelMsg));

  // ---------------------------------------------------------------- the name
  const nameMsg = (text, kind = "") => (($("v1-nmsg").className = "msg " + kind), ($("v1-nmsg").textContent = text));
  const call = (ev) => (ev.preventDefault(), run(async () => {
    const want = $("v1-called").value.replace(/[^\x20-\x7e]/g, "").trim().slice(0, NAME_MAX);
    nameMsg("Saving…");
    name = await withChip(async (u) => (await u.writeName(want), u.readName()));
    show();
    if (name !== want) throw new Error("the name doesn't read back right. Save it again");
    // The firmware that says it: 1.2.0 on, and its test versions from 1.1.2-beta.7.
    const old = !known?.version || /^1\.(0|1\.[01])\b|^1\.1\.2-beta\.[1-6]$/.test(known.version);
    nameMsg(old ? "Saved on the phone. It tells the others on the cave line once it has firmware 1.2.0 or later: see the Update tab." : want ? "Saved on the phone. It restarted, and tells the others on the cave line in a few seconds." : "Saved on the phone. It uses its serial number again.", old ? "note" : "ok");
  }, nameMsg));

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
    if (on && !serial) pick();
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
    await found();
    msg(`Done. ${unit()} now has ${known?.version || "this firmware"}, and has restarted.`, "ok");
  });

  // The whole flash as it was read, to put back later with "A file from this computer".
  function save() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([onChip]));
    a.download = ["echo-phone-v1", label && sn("phone", label.serial), known?.version || "saved", known?.rev].filter(Boolean).join("-") + ".bin";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  $("v1-again").addEventListener("click", again);
  $("v1-install").addEventListener("click", install);
  $("v1-save").addEventListener("click", save);
  $("v1-idform").addEventListener("submit", write);
  $("v1-nform").addEventListener("submit", call);
  $("v1-sn").addEventListener("change", () => (filling = fromList()));
  for (const id of ["v1-ver", "v1-rev", "v1-file"]) $(id).addEventListener("change", pick);
  loadList();
  return {
    connect, hold, letGo, card,
    disconnect: () => (forget(), turn),
    freePort,
    unplugged: () => (busy ? (lost = true) : gone("")),
    get on() { return on; },
    get port() { return port; },
    get serial() { return serial; },
    get heard() { return heard; },
    get busy() { return busy; },
    get title() { return title(); },
    get text() { return (label ? sn("phone", label.serial) + ", " : "") + (onChip && isBlank(onChip) ? "no firmware" : `firmware ${named(known)}`).replace(/^./, (c) => (label ? c : c.toUpperCase())); },
  };
}
