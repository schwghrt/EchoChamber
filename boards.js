// Hardware ID tab: what's burned into the connected board, the
// serial number list, and burning a new ID (Sam, 2026-12-31).
//
// The list is a CSV file in a private GitHub repository that holds nothing else. This
// page is public and stores nothing on a server, so it reads and writes the file through
// GitHub's API with an access token that Sam enters once per browser. It's kept in this
// browser only and sent to api.github.com only. Every write names the version of the file
// it was made from, and GitHub refuses it if the file has changed since: two computers
// can't take the same number.
//
// Each device has its own table and its own numbers. New row fills in the next one, and
// Burn on that row burns it (Sam, 2026-12-31). The row becomes "reserved" before the board
// is burned and "burned" after it read back right, so a crash in between never frees it.
import { FILES, TAGS, addByHand, confirm, editRow, locked, newRow, nextSerial, parseHwid, parseList, parseVariants, removeRow, removeVariant, reserve, revName, sawFirmware, sawLabel, setVariant, sn, typedSn, variantOf, writeList, writeVariants } from "./hwid.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const FILE = "boards.csv", VFILE = "variants.csv";
const STORE = "ec-serial-list";

let api = null;
let board = null;   // the connected board's HWID answer
let list = null;    // { rows, sha } as last read
let variants = { rows: [], sha: undefined }; // the same for what each parts variant is
let plan = null;    // what's waiting for the last click
let tab = "bridge"; // the device whose table shows
let editing = null; // the row in the form, {} = an older unit to add
let working = false;

function msg(text, kind = "") {
  const el = $("b-msg");
  el.className = "msg " + kind;
  el.textContent = text;
}

// ---------------------------------------------------------------- GitHub
const saved = () => {
  try {
    return JSON.parse(localStorage.getItem(STORE)) || null;
  } catch {
    return null;
  }
};
async function gh(path, opts = {}, key = saved()) {
  let r;
  try {
    r = await fetch(`https://api.github.com/repos/${key.repo}${path}`, {
      ...opts, cache: "no-store",
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${key.token}`, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
    });
  } catch {
    throw new Error("GitHub can't be reached. The serial list needs internet");
  }
  if (r.ok) return r.json();
  const e = new Error(
    r.status === 401 ? "GitHub doesn't accept the access token. It may have expired: make a new one"
    : r.status === 403 ? "the access token isn't allowed to do this. It needs Contents: Read and write"
    : r.status === 404 ? "GitHub can't find the repository with this access token"
    : `GitHub answered ${r.status}`);
  e.status = r.status;
  throw e;
}
const toB64 = (s) => btoa(Array.from(new TextEncoder().encode(s), (c) => String.fromCharCode(c)).join(""));
const fromB64 = (s) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

async function readFile(name, parse) {
  const f = await gh(`/contents/${name}`);
  if (f.encoding !== "base64") throw new Error("the serial list is too big to read this way");
  return { rows: parse(fromB64(f.content)), sha: f.sha };
}
const readList = async () => (list = await readFile(FILE, parseList));
const readVariants = async () => (variants = await readFile(VFILE, parseVariants).catch((e) => {
  if (e.status === 404) return { rows: [], sha: undefined }; // none yet
  throw e;
}));
const readAll = () => Promise.all([readList(), readVariants()]);
// change(rows) gives the new rows or throws. Always from a fresh copy; if someone else
// wrote in between, GitHub answers 409 and it starts again from theirs.
async function changeFile(name, read, write, change, why) {
  for (let tries = 0; ; tries++) {
    const now = await read(), next = change(now.rows);
    if (next === now.rows) return now;
    try {
      const r = await gh(`/contents/${name}`, { method: "PUT", body: JSON.stringify({ message: why, content: toB64(write(next)), sha: now.sha }) });
      return { rows: next, sha: r.content.sha };
    } catch (e) {
      if (e.status !== 409 || tries >= 3) throw e;
    }
  }
}
const changeList = async (change, why) => (list = await changeFile(FILE, readList, writeList, change, why));
const changeVariants = async (change, why) => (variants = await changeFile(VFILE, readVariants, writeVariants, change, why));
async function saveKey(ev) {
  ev.preventDefault();
  const key = { repo: $("b-repo").value.trim().replace(/^https:\/\/github\.com\//, "").replace(/(\.git)?\/*$/, ""), token: $("b-token").value.trim() };
  if (!/^[\w.-]+\/[\w.-]+$/.test(key.repo) || !key.token) return msg("Fill in the repository (owner/name) and the access token.", "bad");
  await work(async () => {
    msg("Checking with GitHub…");
    const repo = await gh("", {}, key);
    if (!repo.private) throw new Error("that repository is public. The serial list belongs in a private one");
    try {
      await gh(`/contents/${FILE}`, {}, key);
    } catch (e) {
      if (e.status !== 404) throw e;
      await gh(`/contents/${FILE}`, { method: "PUT", body: JSON.stringify({ message: "Start the serial number list", content: toB64(writeList([])) }) }, key);
    }
    localStorage.setItem(STORE, JSON.stringify(key));
    $("b-token").value = "";
    await readAll();
    msg("The serial list is connected. This browser remembers the access token.", "ok");
  });
}
function forgetKey() {
  localStorage.removeItem(STORE);
  list = plan = null;
  variants = { rows: [], sha: undefined };
  msg("The access token is gone from this browser. The list itself is still on GitHub.");
  draw();
}

// ---------------------------------------------------------------- the board
async function ask(text, ms = 3000) {
  const cur = api.current();
  if (!cur) throw new Error("no unit connected");
  await cur.link.send(text + "\r");
  const m = await cur.link.waitFor(/HWID (?:state=|PLAN |DONE |PRACTICE |ERR ).*$|unknown command/, ms).catch((e) => {
    throw new Error(e.message === "timeout" ? "the unit didn't answer" : "the connection to the unit dropped");
  });
  if (m[0] === "unknown command") throw new Error("this unit's firmware is from before hardware IDs. Update it first");
  const a = parseHwid(m[0]);
  if (a.word === "ERR") throw new Error(a.text);
  return a;
}
const typeOf = (tag) => (/^EchoPhone/.test(tag) ? "phone" : /^EchoDev/.test(tag) ? "dev" : "bridge");
// The board's own values as a row of the list.
const rowOf = (a, mac) => ({ serial: a.serial, type: typeOf(a.device), version: a.version, rev: a.rev, date: a.date, batch: a.batch, variant: a.variant, mac });

async function work(fn) {
  if (working) return;
  working = true;
  draw();
  try {
    await fn();
  } catch (e) {
    msg(e.message[0].toUpperCase() + e.message.slice(1) + ".", "bad");
  } finally {
    working = false;
    draw();
  }
}
async function look() {
  plan = null;
  msg("");
  if (!api.current()) await api.connect();
  if (!api.current()) throw new Error("not connected. The bar at the top says what went wrong");
  board = await ask("hwid");
  if (saved()) await readAll();
}
const check = () => work(async () => {
  await look();
  showTab(typeOf(board.state === "ok" ? board.device : board.build));
});

// Step 1, Burn on a row: the unit checks the values and says what it would burn; the page
// shows it.
const FIELDS = ["type", "version", "rev", "serial", "date", "batch", "variant"];
const planRow = (what) => work(async () => {
  await look();
  const row = { ...rowAt(what), mac: board.mac };
  row.date ||= today(); // not known yet: the day it's burned
  const type = typeOf(board.build);
  if (board.state !== "none") throw new Error("this board already has an ID");
  if (type !== row.type || +board.build.match(/V(\d+)/)[1] !== +row.version) throw new Error(`${sn(row.type, row.serial)} is a row for ${TAGS[row.type]} V${row.version}, but the connected unit is ${TAGS[type]} V${board.build.match(/V(\d+)/)[1]}`);
  reserve(list.rows, row); // throws if the number or the board is taken
  const want = Object.fromEntries(FIELDS.map((k) => [k, row[k]]));
  const a = await sendPlan(want);
  plan = { want, row, bytes: a.bytes, practice: board.burn !== "real" };
});
async function sendPlan(want) {
  const a = await ask("hwid plan " + FIELDS.map((k) => `${k}=${want[k]}`).join(" "));
  const got = rowOf(a, board.mac);
  for (const k of FIELDS) if (String(got[k]) !== String(k === "serial" || k === "batch" || k === "variant" ? +want[k] : want[k])) throw new Error(`the unit understood a different ${k}: ${got[k]}`);
  return a;
}

// Step 2, after the last click. The number is in the list before the chip is touched.
const burn = (p) => ((plan = null), work(async () => {
  const now = await ask("hwid"); // still the same board on the cable?
  if (now.mac !== board.mac) throw new Error("this is a different board now. Check it again");
  if (now.state !== "none") throw new Error("this board already has an ID");
  if ((now.burn !== "real") !== p.practice) throw new Error("the unit's firmware changed. Check the board again");
  const what = `${TAGS[p.row.type]} ${sn(p.row.type, p.row.serial)}`;
  if (!p.practice) {
    msg("Reserving the number…");
    await changeList((rows) => reserve(rows, p.row), `Reserve ${what}`);
  }
  const again = await sendPlan(p.want); // a fresh code: the first one runs out
  if (again.bytes !== p.bytes) throw new Error("the unit would burn something else than it showed. Nothing was burned");
  msg(p.practice ? "Practising…" : "Burning…");
  const done = await ask("hwid burn " + again.code, 10000);
  if (done.word === "PRACTICE") return msg(`Practice run finished. Nothing was burned and the list is unchanged. ${what} is still free.`, "ok");
  board = await ask("hwid");
  if (board.state === "ok") api.gotId(board);
  if (board.state !== "ok" || FIELDS.some((k) => String(rowOf(board, board.mac)[k]) !== String(rowOf(again, board.mac)[k])))
    throw new Error(`the ID doesn't read back right. ${what} stays reserved in the list; don't use it for another board`);
  try {
    await changeList((rows) => withFw(confirm(rows, rowOf(board, board.mac))), `Burned ${what}`);
  } catch (e) {
    throw new Error(`${what} is burned and reads back right, but the list still says "reserved": ${e.message}. Press "Put it in the list" when GitHub works again`);
  }
  msg(`Done. This board is ${what} for good. It reads back right and it's in the list.`, "ok");
}));
const withFw = (rows) => sawFirmware(rows, typeOf(board.device), board.serial, api.firmware(), today());
const addToList = () => work(async () => {
  await changeList((rows) => withFw(confirm(rows, rowOf(board, board.mac))), `Burned ${TAGS[typeOf(board.device)]} ${sn(typeOf(board.device), board.serial)}`);
  msg("It's in the list now.", "ok");
});
// ---------------------------------------------------------------- the rows
const V_NOW = { bridge: "2", phone: "2", dev: "1" }; // what New row makes
const rowAt = (what) => {
  const [type, serial] = what.split(" ");
  const row = list?.rows.find((r) => r.type === type && r.serial === serial);
  if (!row) throw new Error("that row isn't in the list any more");
  return row;
};
function showTab(type) {
  if (type !== tab) editing = null;
  tab = type;
  draw();
}
const addRow = () => work(async () => {
  editing = null;
  const type = tab;
  const { rows } = await changeList((rows) => newRow(rows, type, V_NOW[type], today()), `New ${TAGS[type]} row`);
  msg(`${sn(type, rows.at(-1).serial)} is ready. Edit it if something is different, or burn it.`, "ok");
});
const IN_FORM = ["serial", "version", "rev", "date", "batch", "variant", "use", "sold_to", "sold_date", "fw", "note"];
function openForm(row) {
  editing = row;
  const v = row.status ? { ...row, use: useName(row.use) } : { serial: nextSerial(list.rows, tab), version: "1", rev: "-", batch: "0", variant: "0", use: "Bench" };
  for (const [id, all] of [["rev", ["-", "A", "B", "C", "D"]], ["use", USES]]) $("e-" + id).innerHTML = options(all.includes(v[id]) ? all : [v[id], ...all], v[id]);
  for (const k of IN_FORM) if (k !== "rev" && k !== "use") $("e-" + k).value = v[k] ?? "";
  $("e-serial").value = sn(tab, v.serial);
  msg("");
  draw();
  drawFw();
  $("e-form").scrollIntoView({ block: "nearest" });
  $(locked(row) ? "e-sold_to" : "e-serial").focus();
}
// An Echo Phone's firmware is picked from the versions there are. Anything else can still be typed.
const OTHER = "Another version…", UNKNOWN = "Unknown";
const fetched = {}; // by hardware version, kept once it's here
async function phoneVersions(version) {
  const get = async (f) => {
    const r = await fetch(new URL(f, location.href));
    if (!r.ok) throw new Error(f);
    return r.json();
  };
  const tested = (r) => [r.version, r.beta ? `${r.version} (test version)` : r.version];
  const all = version === "1" ? [...(await get("v1/manifest.json")).releases.map(tested), ...(await get("v1/past.json")).reverse().filter((r) => r.version).map(tested)]
    : ((await get("manifest.json")).devices[`EchoPhoneV${version}`]?.releases || []).map(tested);
  return [...new Map(all)];
}
async function drawFw() {
  const row = editing, version = $("e-version").value.trim(), pick = $("e-fwpick"), now = $("e-fw").value.trim();
  const phone = tab === "phone";
  pick.hidden = !phone;
  $("e-fw").hidden = phone;
  if (!phone) return;
  const show = (all) => {
    if (now && !all.some(([v]) => v === now)) all = [[now, now], ...all];
    pick.innerHTML = [["", UNKNOWN], ...all, [OTHER, OTHER]].map(([v, t]) => `<option value="${esc(v)}"${v === now ? " selected" : ""}>${esc(t)}</option>`).join("");
  };
  show(fetched[version] || []);
  if (fetched[version]) return;
  try {
    const all = await phoneVersions(version);
    fetched[version] = all;
    // Still the same row, and nothing picked or typed meanwhile.
    if (editing === row && $("e-version").value.trim() === version && $("e-fw").hidden && $("e-fw").value.trim() === now) show(all);
  } catch {} // offline: it can be typed
}
function pickFw() {
  const other = $("e-fwpick").value === OTHER;
  $("e-fw").hidden = !other;
  $("e-fw").value = other ? "" : $("e-fwpick").value;
  if (other) $("e-fw").focus();
}
const fwByHand = (r) => !r.status || r.status === "by hand" || r.status === "label";
const save = (ev) => (ev.preventDefault(), work(async () => {
  const was = editing, type = tab;
  const v = Object.fromEntries(IN_FORM.map((k) => [k, $("e-" + k).value.trim()]));
  v.serial = typedSn(type, v.serial);
  if (!fwByHand(was)) delete v.fw; // that one fills itself in
  else if (was.status && v.fw !== was.fw) v.fw_date = ""; // not seen, typed
  const what = `${TAGS[type]} ${sn(type, v.serial)}`; // no buyer in the history's titles
  await changeList((rows) => (was.status ? editRow(rows, was, v) : addByHand(rows, { type, ...v })), `${was.status ? "Edit" : "Add"} ${what}`);
  editing = null;
  msg(`${what} is saved.`, "ok");
}));
const remove = () => work(async () => {
  const { type, serial } = editing;
  await changeList((rows) => removeRow(rows, type, serial), `Remove ${TAGS[type]} ${sn(type, serial)}`);
  editing = null;
  msg(`${TAGS[type]} ${sn(type, serial)} is out of the list.`, "ok");
});

// What each version ("n-" fields), PCB revision ("r-") and parts variant ("v-") is, per device.
const KINDS = ["n", "r", "v"];
const kindOf = (v) => (v.rev === "all" ? "n" : v.variant === "all" ? "r" : "v");
const vOf = (key) => {
  const [version, rev, variant] = key.split(" ");
  return { type: tab, version, rev, variant };
};
const vName = (v) => `${TAGS[v.type]} V${v.version}${v.rev === "all" ? "" : " " + revName(v.rev, +v.variant)}${v.variant === "0" ? " as designed" : ""}`;
const saveNote = (k) => (ev) => (ev.preventDefault(), work(async () => {
  const get = (f) => $(`${k}-${f}`).value.trim();
  const v = { type: tab, version: get("version"), rev: k === "n" ? "all" : get("rev"), variant: k === "v" ? get("variant") : "all", note: get("note") };
  await changeVariants((rows) => setVariant(rows, v), `Note: ${vName(v)}`);
  $(k + "-note").value = "";
  $(`b-${k}add`).open = false;
  msg(`The note for ${vName(v)} is saved.`, "ok");
}));
const dropNote = (key) => work(async () => {
  const { rows } = await readList(), v = vOf(key);
  await changeVariants((all) => removeVariant(all, v, rows), `Remove note: ${vName(v)}`);
  msg(`The note for ${vName(v)} is out of the list.`, "ok");
});
function editNote(key) {
  const v = variantOf(variants.rows, vOf(key)), k = kindOf(v);
  for (const f of ["version", "note", ...(k === "n" ? [] : ["rev"]), ...(k === "v" ? ["variant"] : [])]) $(`${k}-${f}`).value = v[f];
  $(`b-${k}add`).open = true;
  $(k + "-note").focus();
}
// Under the variant's number in the row's form.
function hint() {
  const n = $("e-variant").value.trim(), v = { type: tab, version: $("e-version").value.trim(), rev: $("e-rev").value, variant: n };
  $("e-vhint").textContent = variantOf(variants.rows, v)?.note || (+n ? "No note for this one yet: add it under Parts variants." : "");
}

// ---------------------------------------------------------------- drawing
const USES = ["Bench", "Stock", "Shipped"];
// Rows from before the capitals (Sam, 2026-12-31) say "bench".
const useName = (u) => (u === "backstock" ? "Stock" : cap(u));
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const options = (all, now) => all.map((u) => `<option${u === now ? " selected" : ""}>${esc(u)}</option>`).join("");
const facts = (o) => `<table class="nums">${o.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>`;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const idFacts = (r) => [["Device", `${TAGS[r.type]} V${r.version}`], ["PCB revision", revName(r.rev, r.variant)], ["Serial number", sn(r.type, r.serial)], ["MFG date", r.date], ["PCB batch", +r.batch || "not given"], ["Parts variant", +r.variant ? `${+r.variant}: ${variantOf(variants.rows, r)?.note || "no note yet"}` : "none, as designed"]];

function drawBoard() {
  if (!board) return `<p class="small">Connect a unit and press Check this board.</p>`;
  if (board.state === "bad") return `<p>This board's ID memory holds something this page can't read. It can't be burned again.</p>`;
  if (board.state === "none") return `<p><b>This board has no ID.</b> The firmware treats it as one of the first V2 boards.${list ? " To give it one, press Burn on its row below." : ""}</p>`;
  const inList = list?.rows.find((r) => r.mac === board.mac && r.status === "burned");
  return facts(idFacts(rowOf(board, board.mac))) + (list && !inList ? `<p>The list doesn't have this board as burned yet.</p><div class="tools"><button data-b="add">Put it in the list</button></div>` : "");
}
function drawPlan() {
  if (!plan) return "";
  return `<h3 id="b-ask">${plan.practice ? "Practice: burn this?" : "Are you sure?"}</h3>${facts(idFacts(plan.row))}
      <p>${plan.practice ? "This firmware only practises: it does every step except the burning." : "<b>Burning can't be undone.</b> The board keeps these values forever. Compare the revision with the letter printed on the PCB."}</p>
      <label class="bcheck"><input type="checkbox" id="b-sure"> I've checked every value</label>
      <div class="tools"><button class="go" data-b="burn" disabled>${plan.practice ? "Practise burning" : "Burn permanently"}</button><button data-b="back">Cancel</button></div>`;
}
const firmware = (r) => esc(r.fw) + (r.fw_date ? `<small>seen ${esc(r.fw_date)}</small>` : "") + (r.first_fw && r.first_fw !== r.fw ? `<small>first: ${esc(r.first_fw)}</small>` : "");
const STATUS = { new: "Not burned", "by hand": "Older, no ID", label: "ID label" };
function drawList() {
  if (!list) return "";
  const of = (type) => list.rows.filter((r) => r.type === type).sort((a, b) => a.serial - b.serial);
  const rows = of(tab);
  const heads = ["Serial", "Version", "Rev", "MFG date", "Batch", "Status", "Use", "Sold to", "Sold date", "Firmware", "Note", ""];
  const line = (r) => {
    const id = esc(`${r.type} ${r.serial}`), n = esc(sn(r.type, r.serial));
    const burnable = r.status === "new" || r.status === "reserved";
    return `<tr${r.mac && r.mac === board?.mac ? ' class="me"' : ""}><td><b>${n}</b></td><td>V${esc(r.version)}</td><td>${esc(revName(r.rev, r.variant))}</td><td>${esc(r.date || "Unknown")}</td><td>${esc(+r.batch || "")}</td><td>${esc(STATUS[r.status] || cap(r.status))}</td>
      <td>${esc(useName(r.use))}</td><td class="note">${esc(r.sold_to)}</td><td>${esc(r.sold_date)}</td><td class="note">${firmware(r)}</td><td class="note">${esc(r.note)}</td>
      <td>${burnable ? `<button data-b="plan" data-unit="${id}" aria-label="Burn ${n}">Burn</button> ` : ""}<button data-b="edit" data-unit="${id}" aria-label="Edit ${n}">Edit</button></td></tr>`;
  };
  return `<div class="tabs btabs"><div role="group" aria-label="Device">${Object.keys(TAGS).map((t) => `<button data-b="tab" data-unit="${t}" aria-pressed="${t === tab}">${esc(TAGS[t])}s (${of(t).length})</button>`).join("")}</div></div>` + (rows.length
    ? `<div class="btab"><table class="nums"><thead><tr>${heads.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(line).join("")}</tbody></table></div>`
    : `<p class="small">No ${esc(TAGS[tab])}s yet. Add the older ones first: New row takes the number after the highest.</p>`)
    + `<div class="tools"><button class="go" data-b="new">New row</button><button data-b="older">Add an older unit</button><span style="flex:1"></span><a class="small" href="https://github.com/${esc(saved()?.repo)}/blob/HEAD/${FILE}" target="_blank" rel="noopener">The list on GitHub</a></div>`;
}
function drawNotes(k) {
  const all = variants.rows.filter((v) => v.type === tab && kindOf(v) === k).sort((a, b) => a.version - b.version || a.rev.localeCompare(b.rev) || (+a.variant || 0) - (+b.variant || 0));
  if (!all.length) return `<p class="small">None yet.</p>`;
  return `<div class="btab"><table class="nums"><thead><tr><th>Version</th>${k === "n" ? "" : "<th>Rev</th>"}<th>${k === "v" ? "What's different" : "Note"}</th><th></th></tr></thead><tbody>${all.map((v) => {
    const key = esc(`${v.version} ${v.rev} ${v.variant}`), n = esc(vName(v));
    return `<tr><td>V${esc(v.version)}</td>${k === "n" ? "" : `<td>${esc(revName(v.rev, +v.variant))}${v.variant === "0" ? " (as designed)" : ""}</td>`}<td class="note">${esc(v.note)}</td><td><button data-b="vedit" data-unit="${key}" aria-label="Edit ${n}">Edit</button> <button data-b="vdrop" data-unit="${key}" aria-label="Remove ${n}">Remove</button></td></tr>`;
  }).join("")}</tbody></table></div>`;
}
function draw() {
  const key = saved();
  $("b-board").innerHTML = drawBoard();
  const box = $("b-burn");
  box.innerHTML = drawPlan();
  if (plan && !box.open) box.showModal();
  if (!plan && box.open) box.close();
  $("b-list").innerHTML = drawList();
  $("b-setup").hidden = !!key;
  $("b-vars").hidden = !list;
  for (const k of KINDS) $(`b-${k}list`).innerHTML = list ? drawNotes(k) : "";
  if (!list) editing = null;
  $("e-form").hidden = !editing;
  if (editing) {
    hint();
    $("e-title").textContent = editing.status ? `Edit ${TAGS[tab]} ${sn(tab, editing.serial)}` : `Add an older ${TAGS[tab]}`;
    $("e-why").textContent = !editing.status ? "For a unit with no ID in its chip. Nothing is burned; its number just counts as taken." : locked(editing) ? "The first six are in its chip and can't change." : editing.status === "label" ? "This phone has an ID label in its chip. Changes here don't change that label." : "";
    $("e-fwbox").hidden = !fwByHand(editing);
    $("e-chip").disabled = locked(editing);
    $("e-remove").hidden = !editing.status || locked(editing);
  }
  $("b-forget").hidden = !key;
  for (const e of $("p-boards").querySelectorAll("button,input,select")) if (e.dataset.b !== "burn") e.disabled = working;
}

export function initBoards(hooks) {
  api = hooks;
  $("b-check").addEventListener("click", check);
  $("b-key").addEventListener("submit", saveKey);
  $("b-forget").addEventListener("click", forgetKey);
  const p = $("p-boards");
  $("b-burn").addEventListener("cancel", () => (plan = null)); // Esc
  for (const k of KINDS) $(k + "-form").addEventListener("submit", saveNote(k));
  for (const k of ["version", "rev", "variant"]) $("e-" + k).addEventListener("input", hint);
  $("e-version").addEventListener("change", drawFw);
  $("e-fwpick").addEventListener("change", pickFw);
  for (const e of $("e-form").querySelectorAll("[data-clear]")) e.addEventListener("click", () => ($(e.dataset.clear).value = ""));
  $("e-form").addEventListener("submit", save);
  $("e-remove").addEventListener("click", remove);
  $("e-cancel").addEventListener("click", () => ((editing = null), msg(""), draw()));
  p.addEventListener("change", (e) => {
    if (e.target.id === "b-sure") p.querySelector("[data-b=burn]").disabled = !e.target.checked;
  });
  p.addEventListener("click", (e) => {
    const { b, unit } = e.target.closest("[data-b]")?.dataset || {};
    if (b === "burn" && plan) burn(plan);
    if (b === "add") addToList();
    if (b === "tab") showTab(unit);
    if (b === "vedit") editNote(unit);
    if (b === "vdrop") dropNote(unit);
    if (b === "new") addRow();
    if (b === "older") openForm({});
    if (b === "edit") openForm(rowAt(unit));
    if (b === "plan") planRow(unit);
    if (b === "back") (plan = null), msg(""), draw();
  });
  draw();
}
// The tab was opened: the list doesn't need a unit.
export function boardsShown() {
  if (saved() && !list) work(readAll);
}
// A unit with an ID was connected or updated: note its firmware. Quietly, since nobody
// asked for it just now; without the token nothing happens.
export async function unitSeen(type, serial, fw) {
  if (!api || !saved()) return;
  try {
    await changeList((rows) => sawFirmware(rows, type, serial, fw, today()), `${TAGS[type]} ${sn(type, serial)}: firmware ${fw}`);
    if (!working) $("b-list").innerHTML = drawList();
  } catch (e) {
    if (!working && !$("b-msg").textContent) msg(`The firmware version isn't saved in the list: ${e.message}.`, "bad");
  }
}
// A label was written into an Echo Phone V1 (phone-v1.js): the same goes in the list.
// false = this browser has no access to it.
export async function labelWritten(label, fw) {
  if (!saved()) return false;
  await changeList((rows) => sawFirmware(sawLabel(rows, label), "phone", label.serial, fw, today()), `Label ${TAGS.phone} ${sn("phone", label.serial)}`);
  if (!working) $("b-list").innerHTML = drawList();
  return true;
}
// The list's row for a unit, for the Echo Phone V1's label (phone-v1.js): undefined = not
// in the list, null = this browser has no access to it.
export async function listRow(type, serial) {
  if (!saved()) return null;
  if (!list) await readAll(), draw();
  return list.rows.find((r) => r.type === type && +r.serial === +serial);
}
// The unit went away: what's shown was about that one.
export function boardGone() {
  if (!api || working) return;
  board = plan = null;
  draw();
}
