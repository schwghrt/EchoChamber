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
// A number goes in the list as "reserved" before the board is burned and as "burned" after
// it read back right, so a crash in between never frees it.
import { TAGS, confirm, nextSerial, parseHwid, parseList, reserve, revName, writeList } from "./hwid.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const FILE = "boards.csv";
const STORE = "ec-serial-list";

let api = null;
let board = null;   // the connected board's HWID answer
let list = null;    // { rows, sha } as last read
let plan = null;    // what's waiting for the last click
let draft = null;   // what's typed in the form: drawing it again mustn't lose that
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

async function readList() {
  const f = await gh(`/contents/${FILE}`);
  if (f.encoding !== "base64") throw new Error("the serial list is too big to read this way");
  return (list = { rows: parseList(fromB64(f.content)), sha: f.sha });
}
// change(rows) gives the new rows or throws. Always from a fresh copy; if someone else
// wrote in between, GitHub answers 409 and it starts again from theirs.
async function changeList(change, why) {
  for (let tries = 0; ; tries++) {
    const { rows, sha } = await readList();
    const next = change(rows);
    try {
      const r = await gh(`/contents/${FILE}`, { method: "PUT", body: JSON.stringify({ message: why, content: toB64(writeList(next)), sha }) });
      return (list = { rows: next, sha: r.content.sha });
    } catch (e) {
      if (e.status !== 409 || tries >= 3) throw e;
    }
  }
}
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
    await readList();
    msg("The serial list is connected. This browser remembers the access token.", "ok");
  });
}
function forgetKey() {
  localStorage.removeItem(STORE);
  list = plan = null;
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
const typeOf = (tag) => (/^EchoPhone/.test(tag) ? "phone" : "bridge");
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
const check = () => work(async () => {
  plan = draft = null;
  msg("");
  if (!api.current()) await api.connect();
  if (!api.current()) throw new Error("not connected. The bar at the top says what went wrong");
  board = await ask("hwid");
  if (saved()) await readList();
});

// Step 1: the unit checks the values and says what it would burn; the page shows it.
const FIELDS = ["type", "version", "rev", "serial", "date", "batch", "variant"];
const INPUTS = ["rev", "serial", "date", "batch", "variant", "use", "note"];
const readForm = () => (draft = Object.fromEntries(INPUTS.map((k) => [k, $("b-" + k).value.trim()])));
const makePlan = (ev) => (ev.preventDefault(), readForm(), work(async () => {
  const { use, note, ...typed } = draft;
  const want = { type: typeOf(board.build), version: board.build.match(/V(\d+)/)[1], ...typed };
  const { rows } = await readList();
  const row = { ...want, use, note, serial: String(+want.serial), mac: board.mac };
  reserve(rows, row); // throws if the number or the board is already in it
  const a = await sendPlan(want);
  plan = { want, row, bytes: a.bytes, practice: board.burn !== "real" };
  msg("");
}));
async function sendPlan(want) {
  const a = await ask("hwid plan " + FIELDS.map((k) => `${k}=${want[k]}`).join(" "));
  const got = rowOf(a, board.mac);
  for (const k of FIELDS) if (String(got[k]) !== String(k === "serial" || k === "batch" || k === "variant" ? +want[k] : want[k])) throw new Error(`the unit understood a different ${k}: ${got[k]}`);
  return a;
}

// Step 2, after the last click. The number is in the list before the chip is touched.
const burn = () => work(async () => {
  const p = plan;
  const now = await ask("hwid"); // still the same board on the cable?
  if (now.mac !== board.mac) throw new Error("this is a different board now. Check it again");
  if (now.state !== "none") throw new Error("this board already has an ID");
  if ((now.burn !== "real") !== p.practice) throw new Error("the unit's firmware changed. Check the board again");
  const what = `${TAGS[p.row.type]} ${p.row.serial}`;
  if (!p.practice) {
    msg("Reserving the number…");
    await changeList((rows) => reserve(rows, p.row), `Reserve ${what}`);
  }
  const again = await sendPlan(p.want); // a fresh code: the first one runs out
  if (again.bytes !== p.bytes) throw new Error("the unit would burn something else than it showed. Nothing was burned");
  msg(p.practice ? "Practising…" : "Burning…");
  const done = await ask("hwid burn " + again.code, 10000);
  plan = null;
  if (done.word === "PRACTICE") return msg(`Practice run finished. Nothing was burned and the list is unchanged. ${what} is still free.`, "ok");
  board = await ask("hwid");
  if (board.state !== "ok" || FIELDS.some((k) => String(rowOf(board, board.mac)[k]) !== String(rowOf(again, board.mac)[k])))
    throw new Error(`the ID doesn't read back right. ${what} stays reserved in the list; don't use it for another board`);
  try {
    await changeList((rows) => confirm(rows, rowOf(board, board.mac)), `Burned ${what}`);
  } catch (e) {
    throw new Error(`${what} is burned and reads back right, but the list still says "reserved": ${e.message}. Press "Put it in the list" when GitHub works again`);
  }
  msg(`Done. This board is ${what} for good. It reads back right and it's in the list.`, "ok");
});
const addToList = () => work(async () => {
  await changeList((rows) => confirm(rows, rowOf(board, board.mac)), `Burned ${TAGS[typeOf(board.device)]} ${board.serial}`);
  msg("It's in the list now.", "ok");
});
const setUse = (el) => work(async () => {
  const [type, serial] = el.dataset.use.split(" ");
  await changeList((rows) => rows.map((r) => (r.type === type && r.serial === serial ? { ...r, use: el.value } : r)), `${TAGS[type]} ${serial}: ${el.value}`);
  msg("Saved in the list.", "ok");
});

// ---------------------------------------------------------------- drawing
const USES = ["bench", "shipped"];
const options = (all, now) => all.map((u) => `<option${u === now ? " selected" : ""}>${esc(u)}</option>`).join("");
const facts = (o) => `<table class="nums">${o.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>`;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const idFacts = (r) => [["Device", `${TAGS[r.type]} V${r.version}`], ["PCB revision", revName(r.rev, r.variant)], ["Serial number", r.serial], ["MFG date", r.date], ["PCB batch", +r.batch || "not given"]];

function drawBoard() {
  if (!board) return `<p class="small">Connect a unit and press Check this board.</p>`;
  if (board.state === "bad") return `<p>This board's ID memory holds something this page can't read. It can't be burned again.</p>`;
  if (board.state === "none") return `<p><b>This board has no ID.</b> The firmware treats it as one of the first V2 boards.</p>`;
  const inList = list?.rows.find((r) => r.mac === board.mac && r.status === "burned");
  return facts(idFacts(rowOf(board, board.mac))) + (list && !inList ? `<p>The list doesn't have this board as burned yet.</p><div class="tools"><button data-b="add">Put it in the list</button></div>` : "");
}
function drawForm() {
  if (!list || board?.state !== "none") return "";
  const type = typeOf(board.build);
  if (plan)
    return `<h4 class="parts">${plan.practice ? "Practice: this would be burned" : "This will be burned"}</h4>${facts(idFacts(plan.row))}
      <p>${plan.practice ? "This firmware only practises: it does every step except the burning." : "<b>This can't be undone.</b> The board keeps these values forever. Compare the revision with the letter printed on the PCB."}</p>
      <label class="bcheck"><input type="checkbox" id="b-sure"> I've checked every value</label>
      <div class="tools"><button class="go" data-b="burn" disabled>${plan.practice ? "Practise burning" : "Burn permanently"}</button><button data-b="back">Back</button></div>`;
  const mine = list.rows.find((r) => r.mac === board.mac && r.status === "reserved");
  const v = draft || mine || { serial: nextSerial(list.rows, type), rev: "-", date: today(), batch: 0, variant: 0, use: "bench", note: "" };
  const revs = board.knows.split(",").flatMap((n, i) => (+n < 0 ? [] : i ? String.fromCharCode(64 + i) : "-"));
  return `<h4 class="parts">Give this ${esc(TAGS[type])} an ID</h4>${mine ? `<p>Number ${esc(mine.serial)} is reserved for this board, but not burned yet.</p>` : ""}
    <form id="b-form" class="bform">
      <label>PCB revision<select id="b-rev">${revs.map((r) => `<option value="${r}"${r === v.rev ? " selected" : ""}>${r === "-" ? "- (the first V2 boards)" : esc(r)}</option>`).join("")}</select></label>
      <label>Serial number<input id="b-serial" inputmode="numeric" required value="${esc(v.serial)}"></label>
      <label>MFG date<input id="b-date" type="date" required value="${esc(v.date)}"></label>
      <label>PCB batch, 0 = unknown<input id="b-batch" inputmode="numeric" required value="${esc(v.batch)}"></label>
      <label>Parts variant, 1 = A1, 0 = none<input id="b-variant" inputmode="numeric" required value="${esc(v.variant)}"></label>
      <label>Use (list only)<select id="b-use">${options(USES, v.use)}</select></label>
      <label class="wide">Note (list only)<input id="b-note" maxlength="120" value="${esc(v.note)}"></label>
      <div class="tools wide"><button class="go">Check these values</button></div>
    </form>`;
}
function drawList() {
  if (!list) return "";
  const rows = [...list.rows].sort((a, b) => a.type.localeCompare(b.type) || +a.serial - +b.serial);
  return `<h4 class="parts">Serial list</h4>` + (rows.length
    ? `<div class="btab"><table class="nums"><tr><th>Unit</th><th>Rev</th><th>MFG date</th><th>Batch</th><th>Status</th><th>Note</th><th>Use</th></tr>${rows.map((r) =>
        `<tr${r.mac === board?.mac ? ' class="me"' : ""}><td>${esc(TAGS[r.type])} ${esc(r.serial)}</td><td>${esc(revName(r.rev, r.variant))}</td><td>${esc(r.date)}</td><td>${esc(r.batch)}</td><td>${esc(r.status)}</td><td>${esc(r.note)}</td><td><select data-use="${esc(r.type)} ${esc(r.serial)}" aria-label="Use of ${esc(TAGS[r.type])} ${esc(r.serial)}">${options(USES.includes(r.use) ? USES : [r.use, ...USES], r.use)}</select></td></tr>`).join("")}</table></div>`
    : `<p class="small">No boards yet.</p>`);
}
function draw() {
  const key = saved();
  $("b-board").innerHTML = drawBoard();
  $("b-burn").innerHTML = drawForm();
  $("b-list").innerHTML = drawList();
  $("b-setup").hidden = !!key;
  $("b-forget").hidden = !key;
  for (const e of $("p-boards").querySelectorAll("button,input,select")) if (e.dataset.b !== "burn") e.disabled = working;
}

export function initBoards(hooks) {
  api = hooks;
  $("b-check").addEventListener("click", check);
  $("b-key").addEventListener("submit", saveKey);
  $("b-forget").addEventListener("click", forgetKey);
  const p = $("p-boards");
  p.addEventListener("submit", (e) => e.target.id === "b-form" && makePlan(e));
  p.addEventListener("input", (e) => e.target.closest("#b-form") && readForm());
  p.addEventListener("change", (e) => {
    if (e.target.id === "b-sure") p.querySelector("[data-b=burn]").disabled = !e.target.checked;
    if (e.target.dataset.use) setUse(e.target);
  });
  p.addEventListener("click", (e) => {
    const b = e.target.closest("[data-b]")?.dataset.b;
    if (b === "burn") burn();
    if (b === "add") addToList();
    if (b === "back") (plan = null), msg(""), draw();
  });
  draw();
}
// The tab was opened: the list doesn't need a unit.
export function boardsShown() {
  if (saved() && !list) work(readList);
}
// The unit went away: what's shown was about that one.
export function boardGone() {
  if (!api || working) return;
  board = plan = draft = null;
  draw();
}
