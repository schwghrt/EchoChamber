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

// Echo Phone V1, the prototype (Sam's picture, 2026-12-31): two big round buttons, Talk
// over Ring, each with its label, and a white panel with the volume bars. Its battery
// is beside the logo, PROTOTYPE at the bottom.
const knob = (y) => `<rect x="31" y="${y - 3.5}" width="25" height="7" rx="3.5" class="b"/><path d="M42.5 ${y}h8.5" class="g"/><circle cx="30.5" cy="${y}" r="7" class="b n"/><circle cx="30.5" cy="${y}" r="3" class="b"/>`;
const PHONE_V1 = `<rect x="17" y="3" width="62" height="74" rx="5" class="box"/>` +
  `<path d="M40 44.5h20v-6q0-3 3-3h9q3 0 3 3v28q0 3-3 3h-9q-3 0-3-3v-15h-20z" class="l"/>` +
  row([10, 8, 6, 4, 2], (w, i) => `<path d="M${67.5 - w / 2} ${40 + i * 4.2}h${w}" class="k"/>`) + `<path d="M64.5 64.5h.1M70.5 64.5h.1" class="k"/>` +
  knob(39) + knob(57) +
  `<rect x="64" y="11" width="8" height="16" rx="1.5" class="l"/><rect x="66" y="9" width="4" height="3" class="l"/><path d="M66.5 15h3M66.5 19h3M66.5 23h3" class="k"/>` +
  logo(26, 18, 2.6) + `<path d="M25 70.5h25" class="ptt"/>`;

// Legacy phone: a TP-6N field telephone (Sam's pictures, 2026-12-31). A tall ribbed case,
// the knob in a notch of its top cap, and the handset beside it, all of it seen from the side.
const LEGACY = `<path d="M69 63c3 9-3 14-9 13-5-1-8-5-13-4" class="o"/>` +
  `<rect x="18" y="12" width="29" height="60" class="box"/><path d="M25 20v43M40 20v43" class="v"/>` +
  `<path d="M16 19V5h12v5h8V5h13v14z" class="box"/><path d="M32 7.5v-2.5" class="o"/><path d="M16 63h33v12H16z" class="box"/>` +
  `<path d="M65.5 7h8l4.5 14v32l-13 10-8-7.5 9-10.5 4.5 1v-22l-5-2z" class="hs"/><path d="M74.3 27v11" class="ptt"/>`;

const ICON = { EchoBridgeV2: BRIDGE, EchoPhoneV2: PHONE, EchoPhoneV1: PHONE_V1, legacy: LEGACY };
export const deviceIcon = (dev) => `<svg class="devicon${dev === "legacy" ? " legacy" : ""}" viewBox="0 0 96 80" aria-hidden="true">${ICON[dev] || BRIDGE}</svg>`;
