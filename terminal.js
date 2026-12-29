// Terminal tab (Sam, 2026-12-28): the unit's console, as in `pio device monitor`.
// The unit repeats what you type, so a command shows up with its answer. Lines are
// kept from any tab, so a start or an error is still here when you come to look.

const $ = (id) => document.getElementById(id);
const KEEP = 5000; // lines
// What the page itself says to the unit, and the answers: only shown when typed here.
const FRAMES = /BUS [0-9A-F]{18,}\s*$|^VOX [A-Za-z0-9+/=]{16,}/i;
const OWN = /^\s*(mon( .*)?|MONITOR .*|fwinfo|FWINFO .*|name( .*)?|NAME( .*)?|time set \d+|TIME .*|modem ping|PING .*|vox (on|off)( .*)?|VOX (on|off).*|modem hello|tune( .*)?|TUNE .*|modem: sending HELLO.*)\s*$/;
const OWN_MS = 3000, PING_MS = 30000; // a ping takes a while
// These are followed by the file itself, which can't be typed.
const FILES = /^(fwupdate|fwprompts)\b/;

let api = null;
let lines = []; // { text, kind }: kind "k" = typed here, "t" = a note from the page
let shown = 0, queued = false; // how many of `lines` are on the page
let typed = "", ownUntil = 0;
const history = [];
let at = 0; // place in the history, history.length = the new command

function add(text, kind = "") {
  lines.push({ text, kind });
  if (lines.length > KEEP + 500) {
    lines = lines.slice(-KEEP);
    shown = 0;
  }
  draw();
}
// Once per screen refresh: a unit can print hundreds of lines at once.
function draw() {
  if (queued || $("p-terminal").hidden) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const out = $("k-out");
    const follow = out.scrollHeight - out.scrollTop - out.clientHeight < 30; // not while you read further up
    if (!shown) out.textContent = "";
    const part = document.createDocumentFragment();
    for (const l of lines.slice(shown)) {
      const s = document.createElement("span");
      s.className = l.kind;
      s.textContent = l.text + "\n";
      part.append(s);
    }
    out.append(part);
    shown = lines.length;
    if (follow) out.scrollTop = out.scrollHeight;
    for (const b of ["k-copy", "k-save", "k-clear"]) $(b).disabled = !lines.length;
  });
}
function say(text, kind = "") {
  $("k-msg").className = "msg " + kind;
  $("k-msg").textContent = text;
}
const allText = () => lines.map((l) => l.text).join("\n") + "\n";
const clock = () => new Date().toTimeString().slice(0, 8);

export function terminalOnLine(line) {
  if (FRAMES.test(line) || (OWN.test(line) && Date.now() > ownUntil)) return;
  const mine = typed && line.trim() === typed;
  if (mine) typed = "";
  add(line.trimEnd(), mine ? "k" : "");
}
export function terminalConnected(on) {
  if (on) add(`--- connected ${clock()} ---`, "t");
  else if (lines.length) add(`--- disconnected ${clock()} ---`, "t");
  drawTerminal();
}
export function drawTerminal() {
  const on = !!api?.current();
  $("k-in").disabled = $("k-send").disabled = !on;
  say(on ? "" : "Press Connect at the top first.", on ? "" : "note");
  draw();
}

async function send(e) {
  e.preventDefault();
  const cmd = $("k-in").value.trim();
  if (!cmd) return;
  if (api.busy()) return say("The page is updating the unit. Wait until that's done.", "bad");
  if (FILES.test(cmd)) return say("Use the Update tab for this: the unit waits for a file after this command.", "bad");
  say("");
  if (history[history.length - 1] !== cmd) history.push(cmd);
  at = history.length;
  $("k-in").value = "";
  typed = cmd;
  if (OWN.test(cmd)) ownUntil = Date.now() + (cmd === "modem ping" ? PING_MS : OWN_MS);
  $("k-out").scrollTop = $("k-out").scrollHeight;
  try {
    await api.current().link.send(cmd + "\r");
  } catch {
    say("Couldn't send it: the unit isn't connected any more.", "bad");
  }
}
function recall(e) {
  const step = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  if (!step) return;
  e.preventDefault();
  at = Math.min(history.length, Math.max(0, at + step));
  $("k-in").value = history[at] ?? "";
}

export function initTerminal(hooks, save) {
  api = hooks;
  $("k-form").addEventListener("submit", send);
  $("k-in").addEventListener("keydown", recall);
  $("k-clear").addEventListener("click", () => {
    lines = [];
    shown = 0;
    draw();
  });
  $("k-save").addEventListener("click", () => save(allText()));
  $("k-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(allText());
      say("Copied.", "ok");
    } catch {
      say("The browser didn't allow copying. Use Save.", "bad");
    }
  });
}
