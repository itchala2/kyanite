import { useEffect, useState } from "react";

// The app's colour. Kyanite blue is what every colour in the app was drawn in;
// the other colours are that same palette turned to another hue, so they keep
// its tone: the same depth in the dark surfaces, the same glow in the bright ones.
// The choice is kept on this computer and shared by every Kyanite window.

export interface Accent {
  id: string;
  name: string;
  /** Where blue (216°) moves to on the colour wheel. */
  hue: number;
  /** How much of the colour's strength is kept in the bright colours. */
  vivid: number;
  /** The same for the dark surfaces, which go muddy if warm hues stay strong. */
  depth: number;
  /** Darkens the mid-tones of hues that read brighter than blue, so text on them stays readable. */
  dim: number;
  /** Not a colour of its own: it drifts through all the others, one after the next. */
  cycle?: boolean;
}

const HOME_HUE = 216;

export const ACCENTS: Accent[] = [
  { id: "kyanite", name: "Kyanite", hue: 216, vivid: 1, depth: 1, dim: 1 },
  { id: "amethyst", name: "Amethyst", hue: 262, vivid: 0.92, depth: 0.85, dim: 1 },
  { id: "rose", name: "Rose quartz", hue: 334, vivid: 0.8, depth: 0.6, dim: 0.94 },
  { id: "carnelian", name: "Carnelian", hue: 22, vivid: 0.92, depth: 0.5, dim: 0.9 },
  { id: "citrine", name: "Citrine", hue: 44, vivid: 0.82, depth: 0.45, dim: 0.78 },
  { id: "emerald", name: "Emerald", hue: 152, vivid: 0.7, depth: 0.6, dim: 0.76 },
  { id: "aquamarine", name: "Aquamarine", hue: 186, vivid: 0.78, depth: 0.75, dim: 0.78 },
  { id: "moonstone", name: "Moonstone", hue: 220, vivid: 0.16, depth: 0.3, dim: 1 },
  // Opal is the gem that shows every colour as it turns in the light.
  { id: "opal", name: "Opal", hue: 216, vivid: 1, depth: 1, dim: 1, cycle: true },
];

/** How often the page is repainted while drifting. The step each time is too small to see. */
const DRIFT_MS = 140;

/** How Opal drifts: how long a step of ordinary length takes, and which colours it visits. */
export interface Drift {
  /** Seconds from one colour to the next, for two colours an ordinary distance apart. */
  seconds: number;
  /** The colours visited, by id, in the order they are listed in. At least two. */
  stops: string[];
}

export const DRIFT_SECONDS = { slowest: 90, plain: 26, fastest: 5 };
export const DRIFT_KEY = "kyanite.opal";
const FIXED = ACCENTS.filter((accent) => !accent.cycle);

export function drift(): Drift {
  const plain: Drift = { seconds: DRIFT_SECONDS.plain, stops: FIXED.map((accent) => accent.id) };
  try {
    const kept = JSON.parse(localStorage.getItem(DRIFT_KEY) ?? "{}");
    const stops = FIXED.map((accent) => accent.id).filter((id) => Array.isArray(kept.stops) && kept.stops.includes(id));
    const seconds = Number(kept.seconds);
    return {
      seconds: seconds >= DRIFT_SECONDS.fastest && seconds <= DRIFT_SECONDS.slowest ? seconds : plain.seconds,
      stops: stops.length >= 2 ? stops : plain.stops,
    };
  } catch {
    return plain;
  }
}

/** How far apart two colours are, where 1 is an ordinary step: the turn of the wheel, and how much strength changes. */
function apart(from: Accent, to: Accent) {
  const turn = Math.abs(((to.hue - from.hue + 540) % 360) - 180);
  return (turn + Math.abs(to.vivid - from.vivid) * 90) / 50;
}

/**
 * Opal's colour at a moment: somewhere between two of its colours. It rests on each for a while,
 * then eases to the next along the shorter way round the colour wheel, passing through whatever
 * lies between, with the strength and depth easing too, so every point on the way is a colour
 * tuned like the fixed ones. Colours far apart are given more time, so the drift keeps one pace
 * whichever colours are chosen. It goes by the clock, so every Kyanite window shows the same colour.
 */
function stepsOf(how: Drift) {
  const stops = how.stops.map((id) => FIXED.find((accent) => accent.id === id)).filter((accent): accent is Accent => !!accent);
  return stops.map((from, i) => {
    const to = stops[(i + 1) % stops.length];
    return { from, to, seconds: how.seconds * Math.min(2.6, Math.max(0.6, apart(from, to))) };
  });
}

/** How long one whole round of the chosen colours takes, in seconds. */
export const roundSeconds = (how = drift()) => stepsOf(how).reduce((sum, step) => sum + step.seconds, 0);

export function drifting(ms = Date.now(), how = drift()): Accent {
  const steps = stepsOf(how);
  let at = (ms / 1000) % steps.reduce((sum, step) => sum + step.seconds, 0);
  const step = steps.find((one) => (at < one.seconds ? true : ((at -= one.seconds), false))) ?? steps[0];
  const { from, to } = step;
  // The first fifth of each step is spent resting on the colour.
  const along = Math.max(0, (at / step.seconds - 0.2) / 0.8);
  const t = along * along * along * (along * (along * 6 - 15) + 10);
  const turn = ((to.hue - from.hue + 540) % 360) - 180;
  const mix = (a: number, b: number) => a + (b - a) * t;
  return { id: "opal", name: "Opal", hue: (from.hue + turn * t + 360) % 360, vivid: mix(from.vivid, to.vivid), depth: mix(from.depth, to.depth), dim: mix(from.dim, to.dim), cycle: true };
}

/** Changes how Opal drifts, here and in every other Kyanite window. */
export function setDrift(change: Partial<Drift>) {
  localStorage.setItem(DRIFT_KEY, JSON.stringify({ ...drift(), ...change }));
  applyAccent();
  window.dispatchEvent(new Event(CHANGED));
}

/** The colours in styles.css that follow the app's colour, as drawn in Kyanite blue. */
const BASE: Record<string, string> = {
  "--bg": "#060b17",
  "--surface": "#0a1222",
  "--raised": "#101b31",
  "--line": "#18243b",
  "--line-strong": "#253655",
  "--text": "#dde5f0",
  "--text-2": "#9aa7ba",
  "--text-3": "#64718a",
  "--kyanite-deep": "#2f6fd6",
  "--kyanite": "#6ea8ff",
  "--kyanite-pale": "#b9d4ff",
  "--shade-a": "#071330",
  "--shade-b": "#030814",
  "--shade-c": "#020616",
  "--well": "#040919",
};

export const KEY = "kyanite.accent";
const CHANGED = "kyanite-accent";
/** Sent each time a drifting colour has moved on, for the few things drawn by React and not by styles. */
const DRIFTED = "kyanite-accent-drift";

function toHsl(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function toHex(h: number, s: number, l: number) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return `#${[r, g, b].map((v) => Math.round(Math.min(1, Math.max(0, v + m)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/** A colour drawn in Kyanite blue, as it is in another colour. */
export function turned(hex: string, accent: Accent): string {
  if (accent.id === "kyanite") return hex;
  // Opal as listed is only a name: its colour is wherever the drift is now.
  if (accent.cycle && ACCENTS.includes(accent)) accent = now.cycle ? now : drifting();
  const [h, s, l] = toHsl(hex);
  // Greys and whites belong to no colour.
  if (s < 0.06) return hex;
  const dark = l < 0.22;
  const mid = l >= 0.22 && l < 0.64;
  return toHex((h + accent.hue - HOME_HUE + 360) % 360, s * (dark ? accent.depth : accent.vivid), mid ? l * accent.dim : l);
}

let kept: Accent | null = null;
function saved(): Accent {
  const id = localStorage.getItem(KEY);
  if (kept?.id !== id) kept = ACCENTS.find((accent) => accent.id === id) ?? ACCENTS[0];
  return kept;
}

let now: Accent = ACCENTS[0];
const cache = new Map<string, string>();

/** The app's colour right now. */
export const accent = () => now;

/** A Kyanite-blue colour in the app's current colour. For things drawn by code: the logo and its backdrop. */
export function tint(hex: string): string {
  if (now.id === "kyanite") return hex;
  let out = cache.get(hex);
  if (!out) cache.set(hex, (out = turned(hex, now)));
  return out;
}

/** Puts the saved colour on the page. Run once when a window opens, and again whenever it changes. */
export function applyAccent() {
  window.clearInterval(ticking);
  const chosen = saved();
  if (!chosen.cycle) return paint(chosen);
  const how = drift();
  const step = () => {
    if (document.documentElement.classList.contains("away")) return;
    paint(drifting(Date.now(), how));
    window.dispatchEvent(new Event(DRIFTED));
  };
  step();
  // Drifting fast, the page is repainted more often, so each step stays too small to see.
  ticking = window.setInterval(step, how.seconds < 14 ? 45 : DRIFT_MS);
}

let ticking = 0;

// Another Kyanite window changed the colour, or how Opal drifts: this one follows at once. The browser
// tells every other window of a change to what is kept ("storage"), never the window that made it.
// Done here and not in a component, so it holds for every window whatever it happens to be showing.
window.addEventListener("storage", (event) => {
  if (event.key !== null && event.key !== KEY && event.key !== DRIFT_KEY) return;
  applyAccent();
  window.dispatchEvent(new Event(CHANGED));
});

function paint(accent: Accent) {
  now = accent;
  cache.clear();
  const root = document.documentElement.style;
  for (const [name, hex] of Object.entries(BASE)) {
    if (now.id === "kyanite") root.removeProperty(name);
    else root.setProperty(name, turned(hex, now));
  }
}

/** The colour on the page right now, kept up with a drifting one. For what React draws in the app's colour. */
export function useLiveAccent(): Accent {
  const [value, setValue] = useState(() => now);
  useEffect(() => {
    const sync = () => setValue(now);
    for (const name of [DRIFTED, CHANGED, "storage"]) window.addEventListener(name, sync);
    sync();
    return () => {
      for (const name of [DRIFTED, CHANGED, "storage"]) window.removeEventListener(name, sync);
    };
  }, []);
  return value;
}

export function useAccent(): [Accent, (id: string) => void] {
  const [value, setValue] = useState(saved);
  useEffect(() => {
    const sync = () => {
      applyAccent();
      setValue(saved());
    };
    // "storage" tells the other windows; the second event tells this one.
    window.addEventListener("storage", sync);
    window.addEventListener(CHANGED, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(CHANGED, sync);
    };
  }, []);
  const choose = (id: string) => {
    localStorage.setItem(KEY, id);
    applyAccent();
    window.dispatchEvent(new Event(CHANGED));
  };
  return [value, choose];
}
