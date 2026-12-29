import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { applyAccent, tint } from "../lib/accent";
import { type Cell, type Change, CODE, CodeLogo, noise, WHITE } from "../lib/codeLogo";
import type { Page } from "../lib/leaving";
import { Haze } from "./haze";
import { type Colour, PURE, rgb, Sheet } from "./sheet";
import "./updating.css";

// Kyanite while it updates. The window that was there crumbles into code, keeps its shape for a
// moment, and is thrown apart. The letters are pulled to the middle of the screen, where they
// build the crystal for as long as the installer takes. Then it snaps together, and the new
// Kyanite opens around it. updating.rs tells this page what really happens.

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const TURN = Math.PI * 2;
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const between = (a: number, b: number) => a + Math.random() * (b - a);
const one = <T>(list: ArrayLike<T>) => list[(Math.random() * list.length) | 0];
const eased = (t: number) => ((t = clamp(t)), t * t * (3 - 2 * t));
const frame = () => new Promise((done) => requestAnimationFrame(done));

const LETTERS = CODE.replace(/ /g, "");
const FAMILY = '"Cascadia Code", "Cascadia Mono", Consolas, monospace';
const MONO = `600 11px ${FAMILY}`;

/** All in seconds. The window lets go in the first, and is thrown at the second. */
const LETS_GO = 0.8;
const BLAST = 0.74;
const BURST = 1.05;
const IMPACT = 0.6;
const HOLD = 0.75;
/** However quick the installer is, there is time to see the crystal come together. */
const LEAST = 1.6;

interface Told {
  page: Page;
  /** How large the screen shows everything, before the zoom of the page. */
  scale: number;
  /** Left, top, width, height on the screen: this window, the old one, what it shows, and the new one. */
  mine: number[];
  seen: number[];
  client: number[];
  home: number[];
}

/* ── What there is ─ */

const crystal = new CodeLogo($<HTMLCanvasElement>("crystal"));
const haze = new Haze($<HTMLCanvasElement>("haze"));
const sheet = new Sheet($<HTMLCanvasElement>("letters"));
const crumbs = $<HTMLCanvasElement>("crumbs").getContext("2d")!;
const line = $<HTMLCanvasElement>("line").getContext("2d")!;
let photo = document.createElement("canvas");

/** The state of each letter of the crystal. */
interface State {
  lit: number;
  flash: number;
  /** When it is its turn, from 0 to 1. */
  order: number;
}
let states = new Map<Cell, State>();

/** Where everything is, in the pixels of this page. */
const at = { width: 0, height: 0, x: 0, y: 0, size: 0, unit: 1, window: { x: 0, y: 0, w: 0, h: 0 }, logo: { x: 0, y: 0, size: 0 }, blast: 1, straight: 1 };

type Phase = "burst" | "gather" | "snap" | "failed";
const now = { phase: "burst" as Phase, clock: 0, since: 0, began: 0, seed: 0, built: 0, dark: 0, pull: 1, dim: 0, hit: 0, card: 0, struck: false, left: false, quiet: false, light: false };
let real = 0;
let arrived: { size?: number } | null = null;
let failure = { why: "", back: true };

const passed = () => now.clock - now.since;
const go = (phase: Phase) => {
  now.phase = phase;
  now.since = now.clock;
};
/** How far the snap is, and how long ago it hit. */
const closing = () => (now.phase === "snap" ? clamp(passed() / IMPACT) : 0);
const after = () => (now.phase === "snap" && !now.quiet ? Math.max(0, passed() - IMPACT) : 0);

function lay(size: number) {
  const old = states;
  crystal.layout(size);
  const all = old.size > 0 && [...old.values()].every((s) => s.lit > 0.5) ? 1 : 0;
  states = new Map(crystal.cells.map((cell) => [cell, { lit: all, flash: 0, order: clamp(cell.reach * 0.72 + cell.seed * 0.3) }]));
  haze.lay(at.x, at.y, size);
  at.size = size;
  at.unit = size / 620;
}

function place(told: Told) {
  const scale = devicePixelRatio;
  const { page } = told;
  const [left, top] = told.mine;
  const [x, y, w, h] = told.seen;
  const [shownX, shownY, shownW, shownH] = told.client;
  const [homeX, homeY, homeW, homeH] = told.home;
  Object.assign(at, { width: innerWidth, height: innerHeight, x: (homeX - left + homeW / 2) / scale, y: (homeY - top + homeH / 2) / scale });
  at.window = { x: (x - left) / scale, y: (y - top) / scale, w: w / scale, h: h / scale };
  const [inX, inY] = [(shownX - left) / scale, (shownY - top) / scale];
  at.logo = page.logo ? { x: inX + page.logo.x, y: inY + page.logo.y, size: page.logo.size } : { x: inX + shownW / scale / 2, y: inY + shownH / scale / 2, size: 0 };
  lay(Math.round(page.opens));
  const [midX, midY] = [at.window.x + at.window.w / 2, at.window.y + at.window.h / 2];
  at.blast = Math.hypot(at.window.w / 2 + Math.abs(at.logo.x - midX), at.window.h / 2 + Math.abs(at.logo.y - midY));
  // Coming from a window off to the side, the letters stream across more than they circle.
  at.straight = 1 - 0.6 * clamp(Math.hypot(midX - at.x, midY - at.y) / 600);
  for (const id of ["letters", "crumbs"]) Object.assign($<HTMLCanvasElement>(id), { width: told.mine[2], height: told.mine[3] });
  Object.assign($<HTMLCanvasElement>("line"), { width: 300 * scale, height: 20 * scale });
  $("shade").style.cssText = `left:${at.window.x}px;top:${at.window.y}px;width:${at.window.w}px;height:${at.window.h}px`;
  $("card").style.left = `${at.x}px`;
  $("card").style.top = `${Math.min(at.y + at.size * 0.425, at.height - 104)}px`;
  const beside = Math.min(at.x + at.size * 0.43, at.width - 200);
  $("log").style.left = `${beside}px`;
  $("log").style.top = `${at.y}px`;
  $("log").style.maxWidth = `${Math.min(280, at.width - beside - 12)}px`;
}

/* ── The letters in the air ─ */

interface Bit {
  mode: "wait" | "fly" | "fall";
  ch: string;
  font: string;
  x: number;
  y: number;
  born: number;
  /** One of those that keep coming in from around the crystal. */
  rain?: boolean;
  /** Thrown: from where, how far, and when. */
  from: [number, number];
  way: [number, number];
  bend: number;
  wait: number;
  kick: number;
  long: number;
  colour: Colour;
  spin: number;
  near: number;
  seed: number;
  word?: boolean;
  surface?: boolean;
  /** Falling: to where, from how far, turning how much. */
  cell: Cell | null;
  to: [number, number];
  far: number;
  angle: number;
  turn: number;
  done: number;
  pace: number;
}
let bits: Bit[] = [];
let sparks: { ch: string; x: number; y: number; vx: number; vy: number; life: number; fade: number }[] = [];

function target() {
  for (let n = 0; n < 7; n++) {
    const cell = one(crystal.cells);
    if (states.get(cell)!.order * 0.92 < now.built + 0.08) return cell;
  }
  return one(crystal.cells);
}

/** From where it is now, a letter starts to fall: slowly at first, turning tighter the closer it gets. */
function drop(bit: Bit, pace: number) {
  const cell = target();
  const [x, y] = [at.x - at.size / 2 + cell.x + 3, at.y - at.size / 2 + cell.y];
  return Object.assign(bit, { mode: "fall", done: 0, cell, to: [x, y], far: Math.hypot(bit.x - x, bit.y - y) || 1, angle: Math.atan2(bit.y - y, bit.x - x), turn: between(1.15, 1.9) * (bit.rain ? 1 : at.straight), pace, colour: rgb(tint(cell.ink)) });
}

function falling(bit: Bit, done: number) {
  const u = clamp(done, 0, 0.9999) ** 1.22;
  const r = bit.far * (1 - u) ** 0.72;
  const a = bit.angle + bit.turn * Math.log((bit.far * 1.06) / (r + bit.far * 0.06));
  return [bit.to[0] + Math.cos(a) * r, bit.to[1] + Math.sin(a) * r, r];
}

function rain(bit = {} as Bit) {
  const a = between(0, TURN);
  const r = between(330, 520) * at.unit;
  Object.assign(bit, { x: at.x + Math.cos(a) * r, y: at.y + Math.sin(a) * r * 0.86, ch: one(LETTERS), born: now.clock, font: MONO, rain: true });
  return drop(bit, between(0.3, 0.55));
}

/** Smooth uneven patches, so the window goes in flakes and not in a circle. */
function patch(x: number, y: number) {
  const spot = (i: number, j: number) => noise(i * 13.7 + j * 71.3 + now.seed);
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const [u, v] = [eased(x - i), eased(y - j)];
  return mix(mix(spot(i, j), spot(i + 1, j), u), mix(spot(i, j + 1), spot(i + 1, j + 1), u), v);
}
/** When a spot of the window lets go: patches first, a little sooner near the crystal, ragged at every edge. */
const letsGo = (x: number, y: number) => (0.6 * (patch(x / 150, y / 130) * 0.68 + patch(x / 46 + 40, y / 42) * 0.32) + 0.26 * (Math.hypot(x - at.logo.x, y - at.logo.y) / at.blast) + 0.14 * Math.random()) * LETS_GO;

interface Crumb {
  x: number;
  y: number;
  wait: number;
  way: [number, number];
}
let flakes: Crumb[] = [];
let flake = { w: 0, h: 0 };
let fallen = 0;
let stands = false;

/** Every letter on the window, where it is, and the code its surface turns into. */
function takeApart(told: Told) {
  const scale = devicePixelRatio;
  now.seed = between(0, 900);
  const add = (ch: string, x: number, y: number, wait: number, font: string, colour: string, more?: Partial<Bit>) => {
    const far = Math.hypot(x - at.logo.x, y - at.logo.y) / at.blast;
    const a = Math.atan2(y - at.logo.y, x - at.logo.x) + between(-0.45, 0.45);
    const push = (60 + 420 * Math.random() ** 1.7) * at.unit * (1.1 - 0.65 * far);
    bits.push({
      mode: "wait", ch, x, y, from: [x, y], way: [Math.cos(a) * push, Math.sin(a) * push], bend: between(-0.35, 0.35), wait, kick: BLAST + far * 0.1 + between(0, 0.06), long: between(0.6, 1.05), font, colour: rgb(colour),
      spin: between(-1, 1), near: Math.random() < 0.07 ? between(0.7, 2) : 0, seed: Math.random(), born: 0, cell: null, to: [0, 0], far: 1, angle: 0, turn: 0, done: 0, pace: 1, ...more,
    });
  };
  const [inX, inY] = [(told.client[0] - told.mine[0]) / scale, (told.client[1] - told.mine[1]) / scale];
  for (const run of told.page.letters) for (const [ch, x, y] of run.at) add(ch, x + inX, y + inY, letsGo(x + inX, y + inY), run.font, run.colour, { word: true });
  if (at.logo.size) {
    const behind = new CodeLogo(document.createElement("canvas"));
    behind.layout(at.logo.size);
    for (const cell of behind.cells) {
      if (cell.seed >= 0.5) continue;
      const [x, y] = [at.logo.x - at.logo.size / 2 + cell.x + 3, at.logo.y - at.logo.size / 2 + cell.y];
      add(one(LETTERS), x, y, letsGo(x, y), MONO, tint(cell.ink));
    }
  }
  // The window itself goes in small pieces, and most of them leave a letter where they were.
  // On a very big one the pieces are bigger, not more.
  const grown = Math.max(1, Math.sqrt((at.window.w * at.window.h) / 1_300_000));
  flake = { w: Math.round(8 * grown * scale), h: Math.round(10 * grown * scale) };
  const quiet = ["#1f4a94", "#2f6fd6", "#2f6fd6", "#5b9af5"];
  for (let y = 0; y < photo.height; y += flake.h)
    for (let x = 0; x < photo.width; x += flake.w) {
      const [px, py] = [at.window.x + (x + flake.w / 2) / scale, at.window.y + (y + flake.h / 2) / scale];
      const wait = letsGo(px, py);
      flakes.push({ x, y, wait, way: [between(-5, 5) * scale, between(-12, -2) * scale] });
      if (Math.random() < 0.3) add(one(LETTERS), px, py, wait, MONO, tint(one(quiet)), { surface: true });
    }
  flakes.sort((a, b) => a.wait - b.wait);
}

/* ── Drawing ─ */

/** The window, with the pieces gone that let go already. */
function drawWindow() {
  const { width, height } = crumbs.canvas;
  if (now.phase !== "burst") {
    if (stands) crumbs.clearRect(0, 0, width, height);
    stands = false;
    return;
  }
  const s = passed();
  const scale = devicePixelRatio;
  const [left, top] = [Math.round(at.window.x * scale), Math.round(at.window.y * scale)];
  while (fallen < flakes.length && flakes[fallen].wait <= s) {
    const f = flakes[fallen++];
    crumbs.clearRect(left + f.x, top + f.y, flake.w, flake.h);
  }
  for (let n = fallen - 1; n >= 0 && s - flakes[n].wait < 0.22; n--) {
    const f = flakes[n];
    const q = (s - f.wait) / 0.22;
    const small = 1 - q * 0.75;
    sheet.add((left + f.x + flake.w / 2 + f.way[0] * q) / scale, (top + f.y + flake.h / 2 + f.way[1] * q) / scale, (flake.w * small) / scale, (flake.h * small) / scale, 1, 0, f.x / photo.width, f.y / photo.height, flake.w / photo.width, flake.h / photo.height, [1, 1, 1], 1 - q);
  }
  sheet.send("photo");
}

/** Nothing flies over what there is to read. */
function clearing() {
  if (!now.card) return () => 1;
  const [card, log] = [$("card"), $("log")];
  const rooms = [[at.x, card.offsetTop + 46, 235, 74]];
  if (!log.hidden) rooms.push([log.offsetLeft + log.offsetWidth / 2, log.offsetTop, log.offsetWidth * 0.75, log.offsetHeight * 0.5 + 40]);
  return (x: number, y: number) => {
    let clear = 1;
    for (const [cx, cy, w, h] of rooms) {
      const d = ((x - cx) / w) ** 2 + ((y - cy) / h) ** 2;
      if (d < 1) clear *= 1 - now.card * 0.95 * clamp((1 - Math.sqrt(d)) / 0.5);
    }
    return clear;
  };
}

function drawLetters(dt: number) {
  const t = now.clock;
  const s = passed();
  const clear = clearing();
  if (now.phase === "gather" && now.built > 0.03) {
    const coming = bits.reduce((n, bit) => n + (bit.rain ? 1 : 0), 0);
    for (let n = Math.min(300 - coming, Math.ceil(dt * 170)); n > 0; n--) bits.push(rain());
  }
  const next: Bit[] = [];
  for (const bit of bits) {
    if (bit.mode === "wait") {
      if (now.phase === "burst" && s < bit.wait) {
        next.push(bit);
        continue;
      }
      bit.mode = "fly";
      bit.born = t;
    }
    if (bit.mode === "fly") {
      // First it stays about where it was, so for a moment the window is made of code. Then it is thrown.
      const age = t - bit.born;
      const q = (t - now.began - bit.kick) / bit.long;
      const e = q > 0 ? 1 - (1 - Math.min(1, q)) ** 4 : 0;
      const [swing, drift] = [bit.bend * e, Math.min(age, 0.8) * 7];
      const [wx, wy] = bit.way;
      const long = Math.hypot(wx, wy) || 1;
      bit.x = bit.from[0] + (wx * Math.cos(swing) - wy * Math.sin(swing)) * e + (wx / long) * drift + Math.sin(t * 5 + bit.seed * 40) * 1.2;
      bit.y = bit.from[1] + (wx * Math.sin(swing) + wy * Math.cos(swing)) * e + (wy / long) * drift + Math.cos(t * 4.3 + bit.seed * 70) * 1.2;
      if (q < 1) {
        const own = bit.word && q < 0.1;
        const changes = noise(bit.seed * 99 + Math.floor(t * 14)) < (q > 0 ? 0.5 : 0.16);
        const colour = age < 0.09 || (q > 0 && q < 0.16 && bit.seed < 0.5) ? PURE : bit.colour;
        const hump = Math.sin(clamp(q) * Math.PI);
        const spin = bit.spin * e * (1 - e) * 2;
        const ch = own ? bit.ch : LETTERS[(changes ? (bit.seed * 997 + t * 14) | 0 : (bit.seed * LETTERS.length) | 0) % LETTERS.length];
        sheet.put(ch, own ? bit.font : MONO, colour, bit.x, bit.y, clamp(age * 14) * (bit.surface ? 0.85 : 1) * (bit.near ? 1 - 0.5 * hump : 1) * clear(bit.x, bit.y), 1 + bit.near * hump, Math.cos(spin), Math.sin(spin));
        next.push(bit);
        continue;
      }
      bit.font = MONO;
      bit.ch = one(LETTERS);
      drop(bit, 0.36 + 0.75 * Math.random() ** 1.6);
    }
    bit.done += dt * bit.pace * now.pull;
    if (bit.done >= 1) {
      const state = bit.cell && states.get(bit.cell);
      if (state) state.lit = state.flash = 1;
      if (now.phase === "gather" && bit.rain) next.push(rain(bit));
      continue;
    }
    // Without a pull they only hang and sway.
    const sway = now.dim ? Math.sin(t * 1.1 + bit.angle * 5) * 4 * now.dim : 0;
    const trail = 1 + Math.min(4, Math.abs(now.pull) * 0.4);
    const fresh = bit.rain ? clamp((t - bit.born) * 1.6) : 1;
    for (let g = 2; g >= 0; g--) {
      const [x, y, r] = falling(bit, bit.done - g * 0.013 * trail);
      sheet.put(bit.ch, MONO, !g && bit.done > 0.84 ? PURE : bit.colour, x, y + sway, fresh * (g ? 0.2 / g : mix(0.55, 0.95, bit.done)) * clamp(r / 40, 0.15) * (1 - now.dim * 0.55) * clear(x, y));
    }
    next.push(bit);
  }
  bits = next;
  sparks = sparks.filter((spark) => (spark.life -= dt * spark.fade) > 0);
  const glow = rgb(tint("#6ea8ff"));
  for (const spark of sparks) {
    spark.vx *= 1 - dt * 2.6;
    spark.vy *= 1 - dt * 2.6;
    spark.x += spark.vx * dt;
    spark.y += spark.vy * dt;
    sheet.put(spark.ch, MONO, spark.life > 0.65 ? PURE : glow, spark.x, spark.y, spark.life * clamp((HOLD - 0.06 - after()) / 0.25) * clear(spark.x, spark.y));
  }
  sheet.send("letters");
}

/** Kyanite's own logo, with letters that are there or not. */
const building: Change = (cell, look) => {
  const state = states.get(cell);
  if (!state || state.lit < 0.02) return false;
  const a = after();
  const sweep = a ? clamp(1 - Math.abs(cell.reach - a * 2 + 0.1) / 0.3) : 0;
  const hot = Math.max(state.flash, sweep, now.hit);
  look.alpha = clamp(look.alpha + hot * 0.7) * state.lit * (1 - now.dim * 0.6);
  if (hot > 0.5) look.ink = WHITE;
  return true;
};

let drawn = 0;
function drawCrystal(dt: number) {
  const el = $<HTMLCanvasElement>("crystal");
  const t = now.clock;
  const snapping = now.phase === "snap";
  const pulled = closing();
  for (const state of states.values()) {
    if (snapping && pulled >= 1) state.lit = Math.min(1, state.lit + dt * 12);
    else if (snapping && now.quiet) state.lit = Math.min(1, state.lit + dt * 3);
    else if (now.phase !== "burst" && state.order * 0.92 < now.built - 0.02) state.lit = Math.min(1, state.lit + dt * 1.6);
    else state.lit = Math.max(0, state.lit - dt * 1.3);
    state.flash = Math.max(0, state.flash - dt * 4.5);
  }
  // As often as the app draws it, except while it snaps.
  if (t - drawn > (snapping ? 0.015 : 0.032)) {
    drawn = t;
    crystal.draw(performance.now(), building);
  }
  const a = after();
  const squeeze = pulled < 1 ? 1 - 0.06 * pulled ** 2 : 1;
  const spring = a && a <= 0.68 ? 1 + 0.1 * Math.exp(-a * 6) * Math.cos(a * 17) : 1;
  const shake = now.quiet ? 0 : pulled < 1 ? pulled ** 3 * 2 : a > 0.5 ? 0 : Math.exp(-a * 9) * 5;
  const move = () => between(-shake, shake);
  el.style.transform = `translate(${at.x - at.size / 2 + move()}px, ${at.y - at.size / 2 + move()}px) scale(${squeeze * spring})`;
  // It comes as the letters gather, and leaves with the crystal, when the new window has its own.
  if (now.phase !== "burst") now.dark = Math.min(1, now.dark + dt * 1.6);
  haze.draw(el, eased(now.dark), t, now.light);
}

/* ── What is written under it ─ */

const STEPS: [number, string][] = [[0, "closing kyanite"], [0.115, "keeping the old version"], [0.21, "putting in kyanite.exe"], [0.6, "putting in the rest"], [0.81, "updating the shortcut"], [0.93, "opening the new one"]];

const texts = new Map<HTMLElement, { text: string; since: number }>();
/** Puts new words up letter by letter, through a moment of code. */
function write(el: HTMLElement, text: string) {
  if (texts.get(el)?.text === text) return;
  texts.set(el, { text, since: now.clock });
  el.setAttribute("aria-label", text);
}
function writeOn() {
  for (const [el, { text, since }] of texts) {
    const n = (now.clock - since) * 70;
    const out = [...text].map((ch, i) => (i < n - 7 || ch === " " ? ch : i < n ? LETTERS[(i * 31 + Math.floor(now.clock * 30)) % LETTERS.length] : "\u00a0")).join("");
    if (el.textContent !== out) el.textContent = out;
  }
}

/** Three rows of code too small to read. How far they are lit is how far it is. */
function drawLine() {
  const scale = devicePixelRatio;
  const count = 75;
  const a = after();
  line.setTransform(scale, 0, 0, scale, 0, 0);
  line.clearRect(0, 0, 300, 20);
  line.font = `600 6px ${FAMILY}`;
  line.textBaseline = "middle";
  line.textAlign = "center";
  for (let row = 0; row < 3; row++)
    for (let i = 0; i < count; i++) {
      const spot = (i + noise(i * 3 + row * 17) * 2.4) / count;
      const lit = a > 0 ? 1 : clamp((now.built * 1.03 - spot) * 26);
      const edge = lit > 0 && lit < 1;
      const ch = CODE[(i + row * 41 + (edge ? Math.floor(now.clock * 24) : 0)) % CODE.length];
      if (ch === " " && !edge) continue;
      const run = 0.72 + 0.28 * Math.sin(i * 0.16 - now.clock * 4 + row);
      line.globalAlpha = lit ? mix(0.3, 1, lit) * run : now.light ? 0.3 : 0.22;
      line.fillStyle = now.light ? (lit ? tint("#2f6fd6") : "#38507d") : edge || (a > 0 && a < 0.3) ? WHITE : tint(lit ? "#8fbcff" : "#5b9af5");
      line.fillText(ch === " " ? "=" : ch, i * 4 + 2, 4 + row * 6.2);
    }
}

/** Where it can be clicked. Everywhere else clicks go to what is behind. */
function tellHits() {
  const scale = devicePixelRatio;
  const boxes = [...$("acts").children].map((button) => button.getBoundingClientRect());
  void invoke("updating_hits", { at: boxes.map((b) => [(b.x - 6) * scale, (b.y - 6) * scale, (b.width + 12) * scale, (b.height + 12) * scale]) });
}

function button(text: string, act: () => void, main = false) {
  const el = document.createElement("button");
  el.textContent = text;
  el.onclick = act;
  if (main) el.className = "is-main";
  return el;
}
const details = () =>
  button("details", () => {
    $("log").hidden = !$("log").hidden;
  });

let shows = "";
function drawWords() {
  const [card, log] = [$("card"), $("log")];
  for (const el of [card, log]) {
    el.style.opacity = String(now.card);
    el.style.visibility = now.card ? "visible" : "hidden";
  }
  if (now.card) {
    drawLine();
    writeOn();
  }
  const key = now.phase === "failed" ? "failed" : now.quiet ? "back" : now.phase === "snap" ? (after() > 0 ? "done" : "last") : now.phase;
  if (key === "gather") {
    const past = STEPS.filter(([from]) => from <= now.built);
    write($("step"), past.at(-1)![1]);
    if (!log.hidden) log.textContent = past.map(([, text], n) => `${n < past.length - 1 ? "✓" : "›"} ${text}`).join("\n");
  }
  if (key === shows || key === "burst") return;
  shows = key;
  log.hidden = true;
  const say = (title: string, step: string, ...acts: HTMLElement[]) => {
    write($("title"), title);
    write($("step"), step);
    $("acts").replaceChildren(...acts);
    $("line").style.visibility = key === "failed" || key === "back" ? "hidden" : "";
    tellHits();
  };
  if (key === "gather") say("updating kyanite", STEPS[0][1], details(), button("cancel", cancel));
  else if (key === "last") say("updating kyanite", "almost there");
  else if (key === "done") say("kyanite is updated", "opening it now");
  else if (key === "back") say("update cancelled", "opening the version you had");
  else {
    const { why, back } = failure;
    say("the update didn't go in", why, button("try again", again, true), ...(back ? [button("open the old version", goBack)] : []), details());
    log.textContent = `× ${why}\n${back ? "✓ the old version was put back" : "× the old version could not be put back.\n  try again, or get Kyanite from its page on GitHub"}`;
  }
}

/* ── What can be pressed ─ */

const goOn = (how: "again" | "old" | "swap" | "gone") => void invoke("updating_go_on", { how });
async function cancel() {
  if (await invoke<boolean>("updating_cancel")) now.quiet = true;
}
function goBack() {
  now.quiet = true;
  go("gather");
  goOn("old");
}
function again() {
  real = 0;
  now.built = 0;
  arrived = null;
  go("gather");
  goOn("again");
}

/* ── One moment ─ */

function step(dt: number) {
  now.clock += dt;
  const s = passed();
  if (now.phase === "burst" && s >= BURST) go("gather");
  else if (now.phase === "gather") {
    now.built += (Math.min(0.96, real * 0.92) - now.built) * Math.min(1, dt * 4);
    if (arrived && s > LEAST) go("snap");
  } else if (now.phase === "snap" && s >= IMPACT && !now.struck) {
    now.struck = true;
    now.built = 1;
    if (!now.quiet) {
      now.hit = 1;
      for (let n = 0; n < 150; n++) {
        const a = between(0, TURN);
        const v = between(200, 1250) * at.unit;
        sparks.push({ ch: one(LETTERS), x: at.x + Math.cos(a) * 40, y: at.y + Math.sin(a) * 40, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, fade: between(0.9, 1.7) });
      }
    }
  } else if (now.phase === "snap" && s >= IMPACT + (now.quiet ? 0.35 : HOLD) && !now.left) {
    now.left = true;
    goOn("swap");
  }
  const snapping = now.phase === "snap";
  const wanted = snapping ? 1 + closing() * 15 : now.phase === "failed" ? 0 : 1;
  now.pull += (wanted - now.pull) * Math.min(1, dt * (snapping ? 14 : 3.2));
  now.dim += ((now.phase === "failed" ? 1 : 0) - now.dim) * Math.min(1, dt * 3);
  now.hit = Math.max(0, now.hit - dt * 2.4);
  const reads = now.phase !== "burst" && !(snapping && s > IMPACT + HOLD * 0.55);
  now.card = clamp(now.card + (reads ? dt * 3.2 : -dt * 5));
  sheet.clear(at.width, at.height);
  drawWindow();
  drawLetters(dt);
  drawCrystal(dt);
  drawWords();
}

let last = 0;
function run(time: number) {
  requestAnimationFrame(run);
  const dt = Math.min(0.05, Math.max(0, time - last) / 1000);
  last = time;
  step(dt);
}

/** Words that can be read on the desktop there, whatever is on it. */
async function lookBehind() {
  const scale = devicePixelRatio;
  const top = $("card").offsetTop;
  const bright = await invoke<number>("updating_brightness", { at: [at.x - 210, top, 420, 90].map((n) => Math.round(n * scale)) });
  now.light = bright > 0.55;
  document.documentElement.classList.toggle("is-light", now.light);
  for (const id of ["crystal", "letters"]) $(id).style.filter = now.light ? "brightness(0.5) saturate(1.9)" : "";
}

async function take(told: Told) {
  for (const [key, value] of Object.entries(told.page.look)) localStorage.setItem(key, value);
  applyAccent();
  // The window has just been given its size and its zoom. The zoom alone changes nothing about how many pixels it has, so that is waited for too.
  const until = performance.now() + 1000;
  const settled = () => Math.abs(innerWidth * devicePixelRatio - told.mine[2]) <= 2 && Math.abs(devicePixelRatio - told.scale * told.page.zoom) < 0.02;
  while (!settled() && performance.now() < until) await frame();
  place(told);
  crystal.draw(performance.now(), building);
  const png = await invoke<ArrayBuffer>("updating_picture");
  photo = Object.assign(document.createElement("canvas"), { width: told.seen[2], height: told.seen[3] });
  photo.getContext("2d")!.drawImage(await createImageBitmap(new Blob([png], { type: "image/png" })), 0, 0);
  takeApart(told);
  for (const bit of bits) sheet.glyph(bit.ch, bit.font);
  sheet.bring(photo);
  sheet.clear(at.width, at.height);
  sheet.send("letters");
  crumbs.drawImage(photo, Math.round(at.window.x * devicePixelRatio), Math.round(at.window.y * devicePixelRatio));
  stands = true;
  $("shade").style.visibility = "visible";
  // Three pixels on its top edge, by which updating.rs can tell that this is on the screen.
  const mark = $("mark");
  const [markX, markY] = [told.seen[0] + (told.seen[2] >> 1) - 1 - told.mine[0], told.seen[1] + 1 - told.mine[1]];
  mark.style.cssText = `display:block;left:${markX / devicePixelRatio}px;top:${markY / devicePixelRatio}px;width:${3 / devicePixelRatio}px;height:${3 / devicePixelRatio}px`;
  for (let n = 0; n < 2; n++) await frame();
  await invoke("updating_cover", { since: String(performance.timeOrigin) });
  mark.remove();
  $("crystal").style.visibility = "visible";
  $("shade").animate([{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: "ease-in", fill: "forwards" });
  last = performance.now();
  requestAnimationFrame(run);
  setTimeout(() => void lookBehind(), BURST * 1000 - 60);
}

async function begin() {
  await document.fonts.ready;
  for (const ch of new Set(LETTERS)) sheet.glyph(ch, MONO);
  sheet.send("letters");
  await Promise.all([
    listen<Told>("take", (e) => void take(e.payload)),
    listen<number>("progress", (e) => void (real = e.payload)),
    listen<{ size?: number }>("arrived", (e) => {
      arrived = e.payload ?? {};
      // The new version may well draw it a little bigger or smaller.
      if (arrived.size && Math.abs(Math.round(arrived.size) - at.size) > 1) lay(Math.round(arrived.size));
    }),
    listen("back", () => void (now.quiet = true)),
    listen<typeof failure>("failed", (e) => {
      failure = e.payload;
      arrived = null;
      go("failed");
    }),
    listen("leave", async () => {
      const fade = (id: string) => $(id).animate({ opacity: 0 }, { duration: 110, fill: "forwards", easing: "ease-in-out" }).finished;
      await Promise.all(["crystal", "haze"].map(fade));
      for (let n = 0; n < 2; n++) await frame();
      goOn("gone");
    }),
  ]);
  setInterval(() => void invoke("updating_alive"), 1000);
  await invoke("updating_ready");
}

void begin();
