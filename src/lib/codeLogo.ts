import { tint } from "./accent";
import { hitTest } from "./logo";
import { calm } from "./prefs";

// The Kyanite logo drawn in glowing lines of code, sitting behind a section.
// Rows of text slide past inside the crystal shapes, light travels from the
// base of the spray out to the tips, and the whole thing breathes slowly.

export const CODE =
  "model.load(weights) => { gpu.fit(layers) } token.next() context.keep(chat) " +
  "attention(q, k, v) => { softmax } sample(logits) think() => { answer } ";

/** Text colours for the dark face, light face and tip facet of each blade. */
const INK: [string, string, string][] = [
  ["#3a7be4", "#5b9af5", "#9cc4ff"],
  ["#3a7be4", "#5b9af5", "#9cc4ff"],
  ["#4f8ff0", "#79b0ff", "#b9d4ff"],
  ["#4f8ff0", "#79b0ff", "#b9d4ff"],
  ["#8fbcff", "#c6dcff", "#f2f7ff"],
];

const FONT_PX = 11;
const ROW_PX = 14;
const FRAME_MS = 50;
/** Extra room around the logo, as a share of its size, for the glow. */
const MARGIN = 0.12;

export interface Cell {
  x: number;
  y: number;
  col: number;
  row: number;
  /** A Kyanite-blue colour; it is turned to the app's colour as it is drawn. */
  ink: string;
  blade: number;
  reach: number;
  /** How far it is from the middle of the logo, 0 to about 1. */
  out: number;
  seed: number;
}

export function noise(n: number) {
  const s = Math.sin(n * 127.1) * 43758.5453;
  return s - Math.floor(s);
}

/** How big the logo is drawn in a box, in CSS pixels. */
export const logoSize = (box: { clientWidth: number; clientHeight: number }) => Math.max(220, Math.min(box.clientWidth, box.clientHeight, 760) * 0.92);

/** How a character is about to be drawn. */
export interface Look {
  ch: string;
  alpha: number;
  ink: string;
}

/** Changes how a character is drawn. False leaves it out. */
export type Change = (cell: Cell, look: Look, t: number) => boolean;

export const WHITE = "#f2f7ff";

let ahead = 0;
/** Has the letters count from a moment another program counts from too, so that both draw the same ones. */
export const countFrom = (moment: number) => void (ahead = performance.timeOrigin - moment);

/** How far the startup has come. Distances are from the middle of the logo: 0 there, about 1 at its furthest tip. */
export interface Growing {
  /** How far out the code has grown. */
  out: number;
  /** Where the ring of light is, if one is on its way out. */
  ring: number | null;
}

/** How far behind the growing edge a character stops flickering and settles. */
const SETTLES = 0.22;

/** The logo growing out of its middle. */
export const growing = ({ out, ring }: Growing): Change => (cell, look, t) => {
  // A ragged edge, so it grows like something being typed and not like a circle.
  const age = out - cell.out - cell.seed * 0.16;
  if (age < 0) return false;
  if (age < SETTLES) {
    look.ch = CODE[Math.floor(noise(cell.seed * 57 + Math.floor(t * 22)) * CODE.length)];
    if (look.ch === " ") look.ch = "=";
    look.alpha = 1;
    if (age < SETTLES * 0.6) look.ink = WHITE;
  } else if (ring !== null) {
    const near = 1 - Math.abs(cell.out - ring) / 0.2;
    if (near > 0) look.alpha = Math.min(1, look.alpha + near * 0.7);
    if (near > 0.55) look.ink = WHITE;
  }
  return true;
};

/** How long a wave of light takes from the middle to the tips. */
const WAVE_MS = 1350;
/** A wave of light on its way out, `far` from 0 to 1. */
const waving = (far: number): Change => (cell, look) => {
  const near = 1 - Math.abs(cell.out - far * 2 + cell.seed * 0.1) / 0.2;
  if (near > 0) look.alpha = Math.min(1, look.alpha + near * 0.6);
  if (near > 0.6) look.ink = WHITE;
  return true;
};

export class CodeLogo {
  private ctx: CanvasRenderingContext2D;
  private ink: HTMLCanvasElement;
  private inkCtx: CanvasRenderingContext2D;
  cells: readonly Cell[] = [];
  private size = 0;
  private frame = 0;
  private last = 0;
  /** Something changed that a held-still logo has to be drawn again for. */
  private stale = true;
  private waved = -WAVE_MS;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
    this.ink = document.createElement("canvas");
    this.inkCtx = this.ink.getContext("2d")!;
  }

  /** Lay the logo out for a box of `box` CSS pixels and start drawing. */
  layout(box: number) {
    const size = Math.round(box);
    if (size === this.size) return;
    this.size = size;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const c of [this.canvas, this.ink]) {
      c.width = size * dpr;
      c.height = size * dpr;
    }
    this.canvas.style.width = `${size}px`;
    this.canvas.style.height = `${size}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.inkCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.inkCtx.font = `600 ${FONT_PX}px "Cascadia Code", "Cascadia Mono", Consolas, monospace`;
    this.inkCtx.textBaseline = "middle";

    // The logo's 64×64 box, shrunk to leave the margin, centred on its
    // visual middle (the spray sits a little low in its box).
    const logo = size / (1 + MARGIN * 2);
    const k = logo / 58;
    const ox = size / 2 - 32 * k;
    const oy = size / 2 - 33 * k;
    const colPx = this.inkCtx.measureText("m").width;

    const cells: Cell[] = [];
    const cols = Math.floor(size / colPx);
    const rows = Math.floor(size / ROW_PX);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x = col * colPx;
        const y = row * ROW_PX + ROW_PX / 2;
        const hit = hitTest((x + colPx / 2 - ox) / k, (y - oy) / k);
        if (!hit) continue;
        cells.push({
          x,
          y,
          col,
          row,
          ink: INK[hit.blade][hit.face],
          blade: hit.blade,
          reach: hit.reach,
          out: Math.hypot(x + colPx / 2 - size / 2, y - size / 2) / (logo * 0.5),
          seed: noise(col * 31 + row * 17),
        });
      }
    }
    this.cells = cells;
    this.draw(performance.now());
  }

  /** Asks for one more drawing, for when the colour changes while the logo is held still. */
  refresh() {
    this.stale = true;
  }

  /** Sends one wave of light through it. */
  wave() {
    if (!calm()) this.waved = performance.now();
  }

  start() {
    const tick = (now: number) => {
      this.frame = requestAnimationFrame(tick);
      if (document.hidden || document.documentElement.classList.contains("away") || now - this.last < (now - this.waved < WAVE_MS ? 25 : FRAME_MS)) return;
      // Held still, it is only drawn again when something about it changed.
      if (calm() && !this.stale) return;
      this.last = now;
      const far = (now - this.waved) / WAVE_MS;
      this.draw(now, far < 1 ? waving(far) : undefined);
    };
    this.frame = requestAnimationFrame(tick);
  }

  stop() {
    cancelAnimationFrame(this.frame);
  }

  draw(now: number, change?: Change) {
    const t = (now + ahead) / 1000;
    const { size, inkCtx: ink, ctx } = this;
    if (!size) return;
    this.stale = false;
    ink.clearRect(0, 0, size, size);
    const flickerTick = Math.floor(t * 4);

    for (const cell of this.cells) {
      // Each row slides at its own pace, alternate rows in opposite directions.
      const pace = 1.2 + noise(cell.row) * 2.2;
      const shift = Math.floor(t * pace + noise(cell.row + 9) * 40);
      const at = cell.col + cell.row * 7 + (cell.row % 2 ? shift : -shift);
      const look: Look = { ch: CODE[((at % CODE.length) + CODE.length) % CODE.length], alpha: 1, ink: cell.ink };

      // Light runs from the base of the spray out along each blade.
      const wave = 0.5 + 0.5 * Math.sin(cell.reach * 7 - t * 1.7 + cell.blade * 0.9);
      look.alpha = 0.45 + 0.55 * wave * wave;

      // Now and then a character drops out to a dim dot, like a loose pixel.
      if (noise(cell.seed * 91 + flickerTick) < 0.05) {
        look.ch = ".";
        look.alpha *= 0.5;
      }
      if (change && !change(cell, look, t)) continue;
      if (look.ch === " ") continue;
      ink.globalAlpha = look.alpha;
      ink.fillStyle = tint(look.ink);
      ink.fillText(look.ch, cell.x, cell.y);
    }

    // Breathe: the whole mark swells and brightens very slightly.
    const breath = Math.sin(t * 0.9);
    const scale = 1 + 0.012 * breath;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.translate(size / 2, size / 2);
    ctx.scale(scale, scale);
    ctx.translate(-size / 2, -size / 2);
    ctx.globalCompositeOperation = "lighter";
    ctx.filter = "blur(18px)";
    ctx.globalAlpha = 0.8 + 0.2 * breath;
    ctx.drawImage(this.ink, 0, 0, size, size);
    ctx.filter = "blur(4px)";
    ctx.globalAlpha = 1;
    ctx.drawImage(this.ink, 0, 0, size, size);
    ctx.filter = "none";
    ctx.globalAlpha = 0.85;
    ctx.drawImage(this.ink, 0, 0, size, size);
    ctx.restore();
  }
}
