// Settings tab, "Icon lights": the styles, each with small moving pictures of an
// icon for sound going out, coming in and both (Sam, 2026-12-30). The pictures follow
// src/ui/leds.cpp (drawArrow, drawWave and the meter in renderStatus): a change there
// goes here too.

const STYLES = [
  ["original", "Original", "The ring fills up with how loud the sound coming in is, green, yellow, then red. The center is blue on the headset while you hold talk, on the radio while it's sending, and on the cell phone during a call."],
  ["levels", "Levels, blue for out", "Coming in: the ring fills up with how loud it is, green, yellow, then red. Going out: the whole icon is blue. Both ways: the ring shows the level and the center is blue. The cell phone's center stays blue for the whole call."],
  ["arrows", "Arrows", "A still arrow: up is going out, down is coming in. Both ways lights the whole icon."],
  ["waves", "Waves", "A wave runs over the whole ring, up for going out and down for coming in. Both ways: the top half runs up and the bottom half down."],
  ["center", "From the center", "The wave starts at the middle line. Going out, only the top half runs up. Coming in, only the bottom half runs down. The half that moves has no white in it, so it stands out."],
];
const OUT = 1, IN = 2;
const WAYS = [["Out", OUT], ["In", IN], ["Both", OUT | IN]];
// The original's center doesn't mean "out", so its pictures are three icons instead.
const ORIGINAL = [["Headset", OUT | IN], ["Radio", OUT], ["Cave", IN]];
const waysOf = (style) => (style === "original" ? ORIGINAL : WAYS);

// Centre, then the ring clockwise from 12 o'clock: place, and row from the top.
const LEDS = [[0, 0, 2], [0, -66, 0], [57, -33, 1], [57, 33, 3], [0, 66, 4], [-57, 33, 3], [-57, -33, 1]];
const OFF = [0, 0, 0], WHITE = [255, 255, 255], BLUE = [47, 123, 255], GREEN = [60, 215, 85], YELLOW = [255, 200, 40], RED = [255, 70, 50];
const EVERY_MS = 800, APART = 6.5, TAIL = 0.9, EDGE = 0.5;

const mix = (a, b, v) => a.map((x, i) => Math.round(x * (1 - v) + b[i] * v));
const meterColour = (step) => (step >= 6 ? RED : step === 5 ? YELLOW : GREEN);
// Someone talking, 0 to 6 LEDs: gets louder until it's red, then softer again.
const talk = (ms) => Math.max(1, Math.min(6, Math.round(3.6 + 2.4 * Math.sin(ms / 1300) + 0.9 * Math.sin(ms / 170))));

// The seven LEDs' colours for a style, a direction, a moment.
export function ledColours(style, way, levelColours, ms) {
  const steps = talk(ms), inColour = levelColours ? meterColour(steps) : BLUE;
  const head = (APART * (ms % EVERY_MS)) / EVERY_MS;
  return LEDS.map(([, , row], k) => {
    if (style === "original" || style === "levels") {
      if ((style === "levels" && way === OUT) || (!k && way & OUT)) return BLUE;
      return way & IN && k <= steps ? meterColour(k) : WHITE;
    }
    if (style === "arrows") {
      if ((row === 3 && !(way & IN)) || (row === 1 && !(way & OUT))) return WHITE;
      return way === IN || (way & IN && row > 2) ? inColour : BLUE;
    }
    if (!k) return WHITE;
    const halves = style === "center" || way === (OUT | IN);
    const dir = halves ? (row > 2 ? IN : OUT) : way;
    if (!(way & dir)) return WHITE;
    const at = halves ? 2 * Math.abs(row - 2) : way === IN ? row : 4 - row;
    const behind = (head - at + APART) % APART;
    const v = Math.max(Math.exp(-behind / TAIL), Math.exp(-(((APART - behind) / EDGE) ** 2)));
    const colour = dir === IN ? inColour : BLUE;
    if (style === "center") return mix(OFF, colour, Math.max(v, 0.25)); // dimmer on the Bridge, but a screen shows it darker
    return mix(WHITE, colour, v);
  });
}

const picture = (name, label) =>
  `<span class="lipic"><svg viewBox="-84 -92 168 184" role="img" aria-label="${name}, ${label.toLowerCase()}">` +
  LEDS.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="21"/>`).join("") + `</svg>${label}</span>`;

// Fills #s-lights. colours() says whether the level colours are ticked.
export function initLights(box, colours) {
  box.innerHTML = STYLES.map(
    ([id, name, text]) =>
      `<label class="opt li"><input type="radio" name="s-li" value="${id}"><span><b>${name}</b><small>${text}</small></span>` +
      `<span class="lipics">${waysOf(id).map(([label]) => picture(name, label)).join("")}</span></label>`,
  ).join("");
  const pics = [...box.querySelectorAll("svg")].map((svg, i) => {
    const style = STYLES[Math.floor(i / WAYS.length)][0];
    return { style, way: waysOf(style)[i % WAYS.length][1], dots: [...svg.children] };
  });
  const still = matchMedia("(prefers-reduced-motion:reduce)");
  let last = -100;
  const draw = (now) => {
    requestAnimationFrame(draw);
    if (now - last < 33 || !box.offsetParent) return; // 30 a second like the Bridge, and only while it shows
    last = now;
    for (const p of pics)
      ledColours(p.style, p.way, colours(), still.matches ? 250 : now).forEach((c, k) => p.dots[k].setAttribute("fill", `rgb(${c})`));
  };
  requestAnimationFrame(draw);
}
