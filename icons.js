// The devices as small pictures, for the Map tab and the Update tab (Sam, 2026-12-31:
// "more recognizable"). Drawn from the real front panels, so they stay in step with the
// case: ports, buttons and logo sit where they do on the unit. Drawn for
// 96 x 80 px, where one unit is one pixel. Colours are in index.html (.devicon):
// --k is the outline, which the Map lights up; amber is the buttons and the logo's dots.

const row = (list, f) => list.map(f).join("");

// The logo's sound bars turning into dots. x, y = middle of the first bar.
const BARS = [4, 9, 4, 1, 4, 1, 9];
const logo = (x, y, s) =>
  row(BARS, (h, i) => `<path d="M${x + i * s} ${y - h / 2}v${h}" class="g"/>`) +
  row([[7, 2], [8, 3], [9, 4]], ([i, n]) => row([...Array(n).keys()], (k) => `<circle cx="${x + i * s}" cy="${y + (k - (n - 1) / 2) * 2.6}" r=".8" class="a"/>`));

// Echo Bridge: five ports with their round lights, the cave line's clamp in the middle;
// Ring and Talk; two volume buttons each side of the logo.
const port = (x) => `<rect x="${x - 5}" y="12" width="10" height="22" rx="5" class="b"/><circle cx="${x}" cy="29" r="3.6" class="l"/>`;
const pill = (x, y, w, button) => `<rect x="${x}" y="${y}" width="${w}" height="8.6" rx="4.3" class="b"/><circle cx="${button}" cy="${y + 4.3}" r="3.1" class="a"/>`;
const BRIDGE = `<rect x="4" y="6" width="88" height="68" rx="5" class="box"/>` +
  row([17, 29.5, 66.5, 79], port) +
  `<path d="M37 9.5h22v11l-6.6 11a5 5 0 0 1-8.8 0L37 20.5z" class="b"/><rect x="42" y="11" width="12" height="6" rx="1" class="g2"/><circle cx="48" cy="29" r="3.6" class="l"/>` +
  pill(25, 37, 21.5, 29.5) + pill(49.5, 37, 21.5, 66.5) +
  pill(12.5, 49, 21, 17) + pill(12.5, 60, 21, 17) + pill(62.5, 49, 21, 79) + pill(62.5, 60, 21, 79) +
  logo(38, 58.5, 2.2);

// Echo Phone: three black tabs from each side, left empty (Sam), the logo between the
// top two and the volume band across the middle.
const TABS = [17.5, 37, 56.5];
const PHONE = `<rect x="17" y="3" width="62" height="74" rx="5" class="box"/>` +
  `<path d="M33 42l6 4.7h18l6-4.7M33 51.5l6-4.7h18l6 4.7" class="v"/>` +
  row(TABS, (y) => `<path d="M18.3 ${y - 7.5}h7.2a7.5 7.5 0 0 1 0 15h-7.2z" class="b"/><path d="M77.7 ${y - 7.5}h-7.2a7.5 7.5 0 0 0 0 15h7.2z" class="b"/>`) +
  logo(38, 17.5, 2) +
  `<path d="M26 75.3v-2.3a3 3 0 0 1 3-3h26a3 3 0 0 1 3 3v2.3z" class="b"/><path d="M31 72.8h22" class="g"/>`;

// Legacy phone: a TP-6N field telephone (Sam's picture, 2026-12-31): a tall ribbed case
// with an end cap top and bottom, and its handset lying across it.
const CASE = `<path d="M30 5v-2h5v2" class="o"/><rect x="20.5" y="8" width="29" height="64" class="box"/><path d="M27 15v48M43 15v48" class="v"/>` +
  `<rect x="18.5" y="5" width="33" height="9" rx="2" class="box"/><rect x="18.5" y="63" width="33" height="12" rx="2" class="box"/>`;
const HANDSET = `<path d="M7 15v14" class="ptt"/>` +
  `<path d="M-7-9h14q2.5 0 2.5 2.5v11q0 2-1.5 3.5l-3 3v38q0 3-3 3h-12q-4 0-4-4v-5q0-3 3-3.5l6-1.5v-27l-3-3q-1.5-1.5-1.5-3.5v-11q0-2.5 2.5-2.5z" class="hs"/><path d="M-2.5 12.5h5" class="g"/>`;
const LEGACY = `<path d="M70 60c10 6 9 17-3 17-9 0-15 1-21-3" class="o"/>${CASE}<g transform="translate(34 21) rotate(-42)">${HANDSET}</g>`;

const ICON = { EchoBridgeV2: BRIDGE, EchoPhoneV2: PHONE, legacy: LEGACY };
export const deviceIcon = (dev) => `<svg class="devicon" viewBox="0 0 96 80" aria-hidden="true">${ICON[dev] || BRIDGE}</svg>`;
