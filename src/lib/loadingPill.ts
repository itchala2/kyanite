import { tint } from "./accent";
import { WHITE, noise } from "./codeLogo";
import { Glow } from "./glow";

// The pill beside the model's name while a model loads: its outline becomes a ring of dust with a
// light running round it, and opens into the pill again once the model is there.

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const ease = (v: number) => ((v = clamp(v)), v * v * (3 - 2 * v));
const TURN = Math.PI * 2;

/** A place on the outline of a pill `w` by `h` around 0,0, and which way is out. A pill as wide as it is high is a circle. */
function outline(at: number, w: number, h: number): [number, number, number, number] {
  const r = h / 2;
  const flat = Math.max(0, w - h);
  let d = (((at % 1) + 1) % 1) * (flat * 2 + TURN * r);
  if (d < flat / 2) return [d, -r, 0, -1];
  d -= flat / 2;
  if (d < Math.PI * r) {
    const a = d / r - Math.PI / 2;
    return [flat / 2 + Math.cos(a) * r, Math.sin(a) * r, Math.cos(a), Math.sin(a)];
  }
  d -= Math.PI * r;
  if (d < flat) return [flat / 2 - d, r, 0, 1];
  d -= flat;
  if (d < Math.PI * r) {
    const a = d / r + Math.PI / 2;
    return [-flat / 2 + Math.cos(a) * r, Math.sin(a) * r, Math.cos(a), Math.sin(a)];
  }
  return [d - Math.PI * r - flat / 2, -r, 0, -1];
}

interface Speck {
  at: number;
  /** How far beside the outline, about -1 to 1, mostly near 0. */
  off: number;
  seed: number;
  /** Where it is in the words, and in which colour. */
  x: number;
  y: number;
  ink: string;
}

const specks = (count: number): Speck[] =>
  Array.from({ length: count }, (_, i) => ({
    at: (i + noise(i + 3)) / count,
    off: (noise(i * 3 + 1) + noise(i * 5 + 2) + noise(i * 7 + 4)) / 1.5 - 1,
    seed: noise(i * 11 + 8),
    x: 0,
    y: 0,
    ink: "",
  }));

/** How bright the light is here: sharp in front, fading behind it. */
const lightAt = (at: number, head: number, tail: number) => {
  const behind = (((head - at) % 1) + 1) % 1;
  return behind < tail ? (1 - behind / tail) ** 1.15 : 0;
};
const wobble = (at: number, clock: number) => 0.1 * Math.sin(at * TURN * 3 + clock * 2.1) + 0.055 * Math.sin(at * TURN * 2 - clock * 2.9);
const shade = (light: number) => (light > 0.93 ? WHITE : light > 0.72 ? tint("#b9d4ff") : light > 0.4 ? tint("#7fb2ff") : tint("#4f8ff0"));

export type End = "loaded" | "failed" | "stopped";
const PAD = 26;
/** The ring, across. */
const SIZE = 36;

/**
 * The pill beside the model's name. Its outline becomes the ring, its words the dust.
 * `shut` says how far it has come: 0 is the pill, 1 the ring. Everything follows from it, so it can turn round at any moment.
 */
export class LoadingPill {
  /** The moment the ring closes. */
  onFlash = () => {};
  /** Movement is off: the light still goes round, so that loading is seen, and nothing else moves. */
  private calm = false;
  private phase: "still" | "closing" | "loading" | "sealing" | "opening" = "still";
  private glow: Glow;
  private dust = specks(440);
  private shut = 0;
  private lit = 0;
  private seal = 0;
  private flash = 0;
  private head = 0;
  private clock = 0;
  private wide = 0;
  private high = 0;
  private end: End | null = null;
  private frame = 0;

  /** `stop` lies over the ring and is what is clicked to stop. */
  constructor(private pill: HTMLElement, canvas: HTMLCanvasElement, private stop: HTMLElement) {
    this.glow = new Glow(canvas);
  }

  get busy() {
    return this.phase !== "still";
  }

  /** Reads where the words are, so that the dust can leave from them or land in them. */
  private read() {
    const box = this.pill.getBoundingClientRect();
    [this.wide, this.high] = [box.width, box.height];
    this.glow.size(box.width + PAD * 2, Math.max(box.height, SIZE) + PAD * 2);
    const page = document.createElement("canvas");
    const more = 2;
    [page.width, page.height] = [Math.ceil(box.width * more), Math.ceil(box.height * more)];
    const ctx = page.getContext("2d", { willReadFrequently: true })!;
    ctx.scale(more, more);
    const words = document.createTreeWalker(this.pill, NodeFilter.SHOW_TEXT);
    while (words.nextNode()) {
      const node = words.currentNode as Text;
      if (this.stop.contains(node) || !node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const at = range.getBoundingClientRect();
      const style = getComputedStyle(node.parentElement!);
      ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      ctx.fillStyle = style.color;
      ctx.fillText(node.data, at.x - box.x, at.y - box.y + ctx.measureText("x").fontBoundingBoxAscent);
    }
    const dot = this.pill.querySelector(".pill-dot");
    if (dot) {
      const at = dot.getBoundingClientRect();
      ctx.fillStyle = getComputedStyle(dot).backgroundColor;
      ctx.beginPath();
      ctx.arc(at.x - box.x + at.width / 2, at.y - box.y + at.height / 2, at.width / 2, 0, TURN);
      ctx.fill();
    }
    const { data } = ctx.getImageData(0, 0, page.width, page.height);
    const spots: number[] = [];
    for (let i = 3; i < data.length; i += 4) if (data[i] > 110) spots.push(i - 3);
    this.dust.forEach((s, n) => {
      const i = spots[Math.floor(((n + s.seed) / this.dust.length) * spots.length)] ?? 0;
      s.x = ((i / 4) % page.width) / more;
      s.y = Math.floor(i / 4 / page.width) / more;
      s.ink = `rgb(${data[i]} ${data[i + 1]} ${data[i + 2]})`;
    });
  }

  /** Loading began. `under` when it had already begun before this was on the screen. */
  load(calm: boolean, under = false) {
    this.calm = calm;
    this.read();
    this.pill.classList.add("is-moving");
    this.pill.classList.remove("is-fresh");
    [this.phase, this.shut, this.lit, this.seal, this.flash, this.end] = ["closing", calm || under ? 1 : 0, 0, 0, 0, null];
    // The light sets off from Load, where it was pressed.
    this.head = 0.36;
    cancelAnimationFrame(this.frame);
    let last = performance.now();
    const tick = (now: number) => {
      this.frame = requestAnimationFrame(tick);
      this.step(Math.min(0.05, (now - last) / 1000));
      last = now;
    };
    this.step(0);
    this.frame = requestAnimationFrame(tick);
  }

  /** The words changed while it opens, so the dust lands somewhere else. */
  changed() {
    if (this.phase === "opening") this.read();
  }

  leave() {
    cancelAnimationFrame(this.frame);
  }

  /** Loading is over, and the pill has its new words. */
  finish(how: End) {
    if (!this.busy || this.phase === "sealing" || this.phase === "opening") return;
    this.end = how;
    if (how === "stopped") this.open();
  }

  private open() {
    this.read();
    this.phase = "opening";
    if (this.calm) this.shut = 0;
  }

  /** Moves everything on by this many seconds and draws it. */
  private step(dt: number) {
    this.clock += dt;
    const won = this.end === "loaded";
    if (this.phase === "closing") {
      this.lit = Math.min(1, this.lit + dt / 0.3);
      // Loaded already: it hurries, so that nobody waits for it.
      this.shut = Math.min(1, this.shut + dt / (this.end ? 0.4 : 0.85));
      if (this.shut === 1) this.phase = "loading";
    } else if (this.phase === "loading") {
      this.lit = Math.min(1, this.lit + dt / 0.3);
      if (this.end) won && !this.calm ? (this.phase = "sealing") : this.open();
    } else if (this.phase === "sealing") {
      this.seal = Math.min(1, this.seal + dt / 0.34);
      if (this.seal === 1) {
        this.flash = 1;
        this.onFlash();
        this.open();
      }
    } else {
      // The flash is seen for a moment before it opens.
      if (!won || this.flash < 0.8) this.shut = Math.max(0, this.shut - dt / 0.7);
      if (!won) this.lit = Math.max(0, this.lit - dt / 0.3);
    }
    this.flash = Math.max(0, this.flash - dt / 0.75);
    this.head += dt * mix(0.8, 1.05, this.shut);
    if (this.phase === "opening" && this.shut === 0 && this.flash === 0) {
      this.phase = "still";
      this.pill.classList.remove("is-moving", "is-ring");
      this.pill.classList.toggle("is-fresh", won);
      this.glow.clear();
      this.glow.show(0, 1);
      cancelAnimationFrame(this.frame);
      return;
    }
    this.draw(won);
  }

  private draw(won: boolean) {
    const { glow, shut, seal, flash, lit, clock } = this;
    const ink = glow.on;
    const m = ease((shut - 0.25) / 0.75);
    const pop = won ? Math.sin(clamp((1 - flash) * 3) * Math.PI) * 0.14 * m * (flash > 0 ? 1 : 0) : 0;
    const w = mix(this.wide, SIZE, m) * (1 + pop);
    const h = mix(this.high, SIZE, m) * (1 + pop);
    const cx = PAD + mix(this.wide / 2, SIZE / 2 + 5, m);
    const cy = glow.high / 2;
    const waves = this.calm ? 0 : ease((m - 0.55) / 0.45) * (1 - ease(seal * 1.2)) * (SIZE / 2);
    const tail = mix(0.42, 1, seal);
    const all = won ? ease(seal) * (this.phase === "opening" ? 0.25 + 0.75 * flash : 1) : 0;
    const light = (at: number) => Math.max(lightAt(at, this.head, tail) * (this.phase === "opening" && won ? flash : 1), all) * lit;
    const spread = mix(0.5, SIZE * 0.085, m) * (1 - 0.65 * ease(seal));

    this.pill.classList.toggle("is-ring", (this.phase === "closing" || this.phase === "loading") && shut > 0.5);
    this.pill.style.setProperty("--words", String(clamp(1 - shut * 7)));
    Object.assign(this.stop.style, { left: `${cx - PAD}px`, width: `${SIZE}px`, height: `${SIZE}px` });
    Object.assign(glow.canvas.style, { left: `${-PAD}px`, top: `${(this.high - glow.high) / 2}px` });

    glow.clear();
    // The outline, and the light going round it. It turns to dust as the pill draws in.
    const line = 1 - ease((m - 0.3) / 0.6);
    if (line > 0) {
      const plain = getComputedStyle(this.pill).getPropertyValue("--line-strong");
      const steps = 120;
      ink.lineCap = "butt";
      for (const lights of [false, true])
        for (let i = 0; i < steps; i++) {
          const at = (i + 0.5) / steps;
          const bright = lights ? light(at) : 1;
          if (bright < 0.02) continue;
          const a = outline(i / steps, w - 1, h - 1);
          const b = outline((i + 1.08) / steps, w - 1, h - 1);
          ink.globalAlpha = line * bright;
          ink.lineWidth = lights ? 1 + bright * 0.7 : 1;
          ink.strokeStyle = lights ? shade(bright * (1 - 0.3 * seal)) : plain;
          ink.beginPath();
          ink.moveTo(cx + a[0], cy + a[1]);
          ink.lineTo(cx + b[0], cy + b[1]);
          ink.stroke();
        }
    }
    const top = cy - this.high / 2;
    for (const s of this.dust) {
      const k = ease((shut - s.seed * 0.3) / 0.55);
      const at = s.at - clock * 0.012;
      const [ox, oy, nx, ny] = outline(at, w, h);
      const out = wobble(at, clock) * waves + s.off * spread * (1 + 0.5 * Math.sin(clock * 3 + s.seed * 40) * 0.4);
      const curl = Math.sin(k * Math.PI) * (s.seed - 0.5) * 26;
      const x = mix(PAD + s.x, cx + ox + nx * out, k) - ny * curl;
      const y = mix(top + s.y, cy + oy + ny * out, k) + nx * curl * 0.6;
      const bright = light(at);
      const wordly = (1 - k) * clamp(shut * 9);
      if (wordly > 0.02) {
        ink.globalAlpha = wordly * 0.85;
        ink.fillStyle = s.ink;
        ink.fillRect(x, y, 1, 1);
      }
      if (k > 0.02) {
        ink.globalAlpha = k * lit * mix(0.13 + 0.12 * s.seed, 1, bright);
        // Closed, it is a ring in the app's colour and not a white one.
        ink.fillStyle = shade(bright * (0.75 + 0.35 * s.seed) * (1 - 0.3 * seal));
        const big = 0.9 + 0.45 * bright;
        ink.fillRect(x - big / 2, y - big / 2, big, big);
      }
    }
    glow.show(0.7 + flash * flash * 1.7, 6 + flash * 3);
  }
}
