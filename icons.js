// The devices as small pictures, for the Map tab and the Update tab (Sam, 2026-12-31:
// "more recognizable"). Drawn from the real front panels, so they stay in step with the
// case: ports, buttons, light bars and logo sit where they do on the unit. Drawn for
// 96 x 80 px, where one unit is one pixel. Colours are in index.html (.devicon):
// --k is the outline, which the Map lights up; amber is the buttons and the logo's dots.

const row = (list, f) => list.map(f).join("");

// The logo's sound bars turning into dots. x, y = middle of the first bar.
const BARS = [4, 9, 4, 1, 4, 1, 9];
const logo = (x, y, s) =>
  row(BARS, (h, i) => `<path d="M${x + i * s} ${y - h / 2}v${h}" class="g"/>`) +
  row([[7, 2], [8, 3], [9, 4]], ([i, n]) => row([...Array(n).keys()], (k) => `<circle cx="${x + i * s}" cy="${y + (k - (n - 1) / 2) * 2.6}" r=".8" class="a"/>`));

// Echo Bridge: five ports with their round lights, the cave line's clamp in the middle;
// Ring and Talk; two volume buttons each side of the logo; power at the right edge.
const port = (x) => `<rect x="${x - 5}" y="12" width="10" height="22" rx="5" class="b"/><circle cx="${x}" cy="29" r="3.6" class="l"/>`;
const pill = (x, y, w, button) => `<rect x="${x}" y="${y}" width="${w}" height="8.6" rx="4.3" class="b"/><circle cx="${button}" cy="${y + 4.3}" r="3.1" class="a"/>`;
const BRIDGE = `<rect x="4" y="6" width="88" height="68" rx="5" class="box"/>` +
  row([17, 29.5, 66.5, 79], port) +
  `<path d="M37 9.5h22v11l-6.6 11a5 5 0 0 1-8.8 0L37 20.5z" class="b"/><rect x="42" y="11" width="12" height="6" rx="1" class="g2"/><circle cx="48" cy="29" r="3.6" class="l"/>` +
  pill(25, 37, 21.5, 29.5) + pill(49.5, 37, 21.5, 66.5) +
  pill(12.5, 49, 21, 17) + pill(12.5, 60, 21, 17) + pill(62.5, 49, 21, 79) + pill(62.5, 60, 21, 79) +
  `<path d="M90.3 53.5h-1.5a4.5 4.5 0 0 0 0 9h1.5z" class="b"/><circle cx="88.2" cy="58" r="1.7" class="g"/>` +
  logo(38, 58.5, 2.2);

// Echo Phone: three black tabs from each side, light bars round the ends of the right
// ones, the logo between the top two and the volume band across the middle.
const TABS = [17.5, 37, 56.5];
const PHONE = `<rect x="17" y="3" width="62" height="74" rx="5" class="box"/>` +
  `<path d="M33 42l6 4.7h18l6-4.7M33 51.5l6-4.7h18l6 4.7" class="v"/>` +
  row(TABS, (y) => `<path d="M18.3 ${y - 7.5}h7.2a7.5 7.5 0 0 1 0 15h-7.2z" class="b"/><path d="M77.7 ${y - 7.5}h-7.2a7.5 7.5 0 0 0 0 15h7.2z" class="b"/>` +
    `<path d="M67.8 ${y - 8.7}a9.2 9.2 0 0 0 0 17.4" pathLength="49" class="led"/>`) +
  // cave, bell, microphone
  `<path d="M20.5 20.5l2-4 3-2.5 2.5 2 2 4.5h-2.8l-1-2.5h-1.7l-1 2.5z" class="w"/>` +
  `<path d="M21 40c1.7-1 1.2-6.5 4.2-6.5s2.5 5.5 4.2 6.5z" class="w"/><circle cx="25.2" cy="41.3" r="1" class="w"/>` +
  `<rect x="23.7" y="51.5" width="3" height="5.5" rx="1.5" class="w"/><path d="M22 55.5a3.2 3.2 0 0 0 6.4 0M25.2 58.7v2.3M23.2 61.3h4" class="g"/>` +
  // battery, speaker, headset
  `<path d="M67.5 16.5h1.3v-1.5h7v5h-7v-1.5h-1.3z" class="w"/>` +
  `<path d="M67.5 35.6h2l2.8-2.3v7.4l-2.8-2.3h-2z" class="w"/><path d="M74 34.8a3.5 3.5 0 0 1 0 4.4" class="g"/>` +
  `<path d="M68.5 57v-1a3.2 3.2 0 0 1 6.4 0v1M74.9 57.5c0 2.5-1 3-2.9 3" class="g"/><path d="M68.5 55.8v2.2M74.9 55.8v2.2" class="g h"/>` +
  logo(38, 17.5, 2) +
  `<path d="M26 75.3v-2.3a3 3 0 0 1 3-3h26a3 3 0 0 1 3 3v2.3z" class="b"/><path d="M31 72.8h22" class="g"/>`;

const LEGACY = `<path d="M18 38h60l7 38H11z" class="box"/><circle cx="48" cy="57" r="11" class="t"/><circle cx="48" cy="57" r="3" class="d"/><path d="M34 38v-9M62 38v-9" class="o"/><path d="M9 25c0-13 16-19 39-19s39 6 39 19c0 5-3 7-7 7h-7c-4 0-6-2-6-6 0-3-7-5-19-5s-19 2-19 5c0 4-2 6-6 6h-7c-4 0-7-2-7-7z" class="box"/>`;

const ICON = { EchoBridgeV2: BRIDGE, EchoPhoneV2: PHONE, legacy: LEGACY };
export const deviceIcon = (dev) => `<svg class="devicon" viewBox="0 0 96 80" aria-hidden="true">${ICON[dev] || BRIDGE}</svg>`;
