import { tint } from "./accent";
import { WHITE } from "./codeLogo";
import { Glow } from "./glow";

// The shapes beside "Thinking". Each gives lines in a box from -1 to 1, with how near and how lit every point is.

const TURN = Math.PI * 2;
const { sin, cos } = Math;
type P3 = [number, number, number];
/** x, y, how near (-1 to 1), how lit (0 to 1). */
type Spot = [number, number, number, number];
interface Line {
  spots: Spot[];
  pale?: boolean;
  /** How much of it is there, 0 to 1. */
  show?: number;
}
type Shape = (t: number) => Line[];

const spin = (a: number, b: number, by: number): [number, number] => [a * cos(by) - b * sin(by), a * sin(by) + b * cos(by)];
function seen([x, y, z]: P3, size: number, light = 0): Spot {
  const near = 1 / (1 - z * 0.22);
  return [x * size * near, y * size * near, Math.max(-1, Math.min(1, z)), light];
}
const running = (at: number, head: number, tail: number) => {
  const behind = (((head - at) % 1) + 1) % 1;
  return behind < tail ? 1 - behind / tail : 0;
};
function tilt(p: P3, a: number, b: number): P3 {
  let [x, y, z] = p;
  [x, z] = spin(x, z, a);
  [y, z] = spin(y, z, b);
  return [x, y, z];
}

/** A cube with a fourth direction. Turning in it, the inner cube passes through the outer one. */
const hypercube: Shape = (t) => {
  const corners = Array.from({ length: 16 }, (_, n) => {
    let [x, y, z, w]: number[] = [0, 1, 2, 3].map((bit) => ((n >> bit) & 1 ? 1 : -1));
    [x, w] = spin(x, w, t * 0.75);
    [y, w] = spin(y, w, t * 0.32);
    const k = 1 / (2.6 - w);
    return { p: tilt([x * k, y * k, z * k], 0.5 + t * 0.28, 0.42), w };
  });
  const lines: Line[] = [];
  for (let n = 0; n < 16; n++)
    for (let bit = 0; bit < 4; bit++) {
      const to = n | (1 << bit);
      if (to === n) continue;
      lines.push({ spots: [n, to].map((c) => seen(corners[c].p, 0.86, Math.max(0, corners[c].w - 0.2) * 0.75)), pale: bit === 3 });
    }
  return lines;
};

/** Rings that all run through each other, turning inside out. */
const insideOut: Shape = (t) =>
  Array.from({ length: 7 }, (_, n) => {
    const spots: Spot[] = [];
    for (let i = 0; i <= 44; i++) {
      const a = (i / 44) * TURN;
      const b = a + (n / 7) * TURN;
      let [x, y, z, w] = [cos(a), sin(a), cos(b), sin(b)].map((v) => v * 0.707);
      [x, w] = spin(x, w, t * 0.6);
      [y, z] = spin(y, z, t * 0.35);
      const k = 0.62 / (1.42 - w);
      spots.push(seen(tilt([x * k, y * k, z * k], 0.4, 0.9), 1.32, running(i / 44, t * 0.35 + n / 7, 0.45)));
    }
    return { spots };
  });

/** One line tied through itself, with a light running along it. */
const knot: Shape = (t) => {
  const spots: Spot[] = [];
  for (let i = 0; i <= 150; i++) {
    const a = (i / 150) * TURN;
    const r = 0.62 + 0.3 * cos(3 * a);
    const p: P3 = [r * cos(2 * a), r * sin(2 * a), 0.42 * sin(3 * a)];
    spots.push(seen(tilt(p, t * 0.8, 0.5 + 0.35 * sin(t * 0.4)), 1, running(i / 150, t * 0.3, 0.4)));
  }
  return [{ spots }];
};

/** Two crystals growing through each other. */
const crystals: Shape = (t) =>
  [0, 1].flatMap((which) => {
    const way = which ? -1 : 1;
    const long = 0.88 + 0.12 * sin(t * 1.3 + which * Math.PI);
    const wide = 0.4;
    const turn = (p: P3): P3 => {
      let [x, y, z] = p;
      [x, z] = spin(x, z, t * 0.9 * way);
      [x, y] = spin(x, y, way * (0.75 + 0.3 * sin(t * 0.45)));
      return tilt([x, y, z], t * 0.35, 0.25);
    };
    const tips = [turn([0, -long, 0]), turn([0, long, 0])];
    const waist = [0, 1, 2, 3].map((n) => turn([wide * cos((n * TURN) / 4), 0, wide * sin((n * TURN) / 4)]));
    const lit = (n: number) => 0.55 * Math.max(0, sin(t * 1.8 + n * 1.6 + which * 2));
    return waist.flatMap((p, n) => [
      ...tips.map((tip, k) => ({ spots: [seen(tip, 1.02, lit(n + k) + 0.25), seen(p, 1.02, lit(n))], pale: !!which })),
      { spots: [seen(p, 1.02, lit(n)), seen(waist[(n + 1) % 4], 1.02, lit(n + 1))], pale: !!which },
    ]);
  });

/** A band with only one side: the light goes round twice to come back to where it began. */
const oneSide: Shape = (t) => {
  const at = (a: number, v: number): P3 => {
    const r = 0.68 + v * cos(a / 2 + t * 0.5);
    return tilt([r * cos(a), r * sin(a), v * sin(a / 2 + t * 0.5)], 0.5 * sin(t * 0.5), 0.95 + 0.2 * cos(t * 0.37));
  };
  const edge: Spot[] = [];
  for (let i = 0; i <= 120; i++) edge.push(seen(at((i / 120) * TURN * 2, 0.3), 1, running(i / 120, t * 0.22, 0.35)));
  const rungs = Array.from({ length: 22 }, (_, n) => {
    const a = (n / 22) * TURN;
    return { spots: [seen(at(a, -0.3), 1), seen(at(a, 0.3), 1)] };
  });
  return [...rungs, { spots: edge, pale: true }];
};

/** Straight lines that twist into an hourglass, through its middle and out the other side. */
const twister: Shape = (t) => {
  const twist = 2.75 * sin(t * 0.55);
  const at = (a: number, y: number) => seen(tilt([0.6 * cos(a), y, 0.6 * sin(a)], t * 0.4, 0.42 + 0.2 * sin(t * 0.3)), 0.98, 0);
  const count = 14;
  const lines: Line[] = [];
  const ends: Spot[][] = [[], []];
  for (let n = 0; n <= count; n++) {
    const a = (n / count) * TURN;
    const [top, foot] = [at(a - twist / 2, -0.72), at(a + twist / 2, 0.72)];
    top[3] = foot[3] = running(n / count, t * 0.4, 0.4);
    ends[0].push(top);
    ends[1].push(foot);
    if (n < count) lines.push({ spots: [top, foot] });
  }
  // The rims are round, with more points than there are lines.
  for (const [side, y] of [[-0.5, -0.72], [0.5, 0.72]]) lines.push({ pale: true, spots: Array.from({ length: 37 }, (_, i) => at((i / 36) * TURN + side * twist, y)) });
  return lines;
};

/** The simplest crystal in four directions: eight points, each joined to all but the one across. */
const crystal4: Shape = (t) => {
  const points = Array.from({ length: 8 }, (_, n) => {
    let [x, y, z, w]: number[] = [0, 1, 2, 3].map((d) => (n >> 1 === d ? (n & 1 ? 1 : -1) : 0));
    [x, w] = spin(x, w, t * 0.6);
    [y, z] = spin(y, z, t * 0.42);
    [z, w] = spin(z, w, t * 0.27);
    const k = 1.36 / (2 - w);
    return seen(tilt([x * k, y * k, z * k], 0.6 + t * 0.2, 0.5), 1.2, Math.max(0, w) * 0.8);
  });
  const lines: Line[] = [];
  for (let a = 0; a < 8; a++) for (let b = a + 1; b < 8; b++) if (a >> 1 !== b >> 1) lines.push({ spots: [points[a], points[b]], pale: (a >> 1) + (b >> 1) > 3 });
  return lines;
};

/** Three rings, each turning its own way through the others. */
const rings: Shape = (t) =>
  [0, 1, 2].flatMap((n) => {
    const place = (a: number, r: number): P3 => {
      let [x, y, z]: P3 = [r * cos(a), r * sin(a), 0];
      [x, z] = spin(x, z, t * (0.9 - n * 0.22) * (n === 1 ? -1 : 1) + n * 1.05);
      [y, z] = spin(y, z, n * 1.05 + t * 0.4 * (n - 1));
      return tilt([x, y, z], t * 0.2, 0.4);
    };
    return [0.9, 0.76].map((r, edge) => ({
      pale: !edge,
      spots: Array.from({ length: 49 }, (_, i) => seen(place((i / 48) * TURN, r), 0.92, edge ? 0 : running(i / 48, t * 0.45 + n / 3, 0.35))),
    }));
  });

/** A bottle whose neck goes in through its own side and becomes its inside. */
const bottle: Shape = (t) => {
  const at = (u: number, v: number, light = 0): Spot => {
    const [c, s, a] = [cos(u), sin(u), cos(v)];
    const x = (-2 / 15) * c * (3 * a - 30 * s + 90 * c ** 4 * s - 60 * c ** 6 * s + 5 * c * a * s);
    const y = (-1 / 15) * s * (3 * a - 3 * c ** 2 * a - 48 * c ** 4 * a + 48 * c ** 6 * a - 60 * s + 5 * c * a * s - 5 * c ** 3 * a * s - 80 * c ** 5 * a * s + 80 * c ** 7 * a * s);
    const z = (2 / 15) * (3 + 5 * c * s) * sin(v);
    return seen(tilt([x * 0.42, (2.1 - y) * 0.42, z * 0.55], t * 0.6, 0.3 + 0.25 * sin(t * 0.33)), 0.95, light);
  };
  const along = Array.from({ length: 6 }, (_, n) => ({ spots: Array.from({ length: 49 }, (_, i) => at((i / 48) * Math.PI, (n / 6) * TURN, running(i / 48, t * 0.3 + n * 0.04, 0.3))) }));
  const across = Array.from({ length: 11 }, (_, n) => ({ pale: true, show: 0.6, spots: Array.from({ length: 21 }, (_, i) => at(((n + 0.5) / 11) * Math.PI, (i / 20) * TURN)) }));
  return [...along, ...across];
};

const SHAPES: [id: string, name: string, shape: Shape][] = [
  ["hypercube", "4D cube", hypercube],
  ["insideout", "Inside out", insideOut],
  ["knot", "Knot", knot],
  ["crystals", "Two crystals", crystals],
  ["oneside", "One-sided band", oneSide],
  ["twister", "Hourglass", twister],
  ["crystal4", "4D crystal", crystal4],
  ["rings", "Three rings", rings],
  ["bottle", "Bottle in itself", bottle],
];

/* One shape flowing into the next. */

const PIECES = 252;
/** Cuts a shape into the same number of pieces as every other, always in the same order, so each has a place to go. */
function pieces(lines: Line[]): Line[] {
  const out: Line[] = [];
  // Round lines have many points and get more pieces, or they would turn angular.
  const share = lines.map((line) => Math.max(6, line.spots.length - 1));
  const whole = share.reduce((sum, part) => sum + part, 0);
  let before = 0;
  lines.forEach((line, n) => {
    const start = Math.floor((before / whole) * PIECES);
    const count = Math.floor(((before += share[n]) / whole) * PIECES) - start;
    const at = (k: number): Spot => {
      const where = k * (line.spots.length - 1);
      const i = Math.min(line.spots.length - 2, Math.floor(where));
      return line.spots[i].map((v, d) => v + (line.spots[i + 1][d] - v) * (where - i)) as Spot;
    };
    for (let i = 0; i < count; i++) out.push({ spots: [at(i / count), at((i + 1) / count)], pale: line.pale, show: line.show });
  });
  return out;
}
const smooth = (v: number) => ((v = Math.max(0, Math.min(1, v))), v * v * (3 - 2 * v));
const STAYS = 3;
const FLOWS = 1.5;

/** Goes through all of these, over and over. */
const flowing = (all: Shape[]): Shape => {
  return (t) => {
    const round = t / (STAYS + FLOWS);
    const n = Math.floor(round);
    const k = ((round - n) * (STAYS + FLOWS) - STAYS) / FLOWS;
    const [a, b] = [all[n % all.length](t), all[(n + 1) % all.length](t)];
    if (k <= 0) return a;
    const [from, to] = [pieces(a), pieces(b)];
    return from.map((piece, i): Line => {
      // It runs through the shape as a wave, not all of it at once.
      // Each end by itself, so pieces that belong together stay joined.
      const goes = [0, 1].map((e) => smooth(k * 1.5 - ((i + e) / PIECES) * 0.5));
      const go = goes[0];
      const spots = piece.spots.map((spot, e): Spot => {
        const end = to[i].spots[e];
        const go = goes[e];
        const lift = sin(go * Math.PI);
        const [x, y] = [spot[0] + (end[0] - spot[0]) * go, spot[1] + (end[1] - spot[1]) * go];
        const [sx, sy] = spin(x, y, lift * 0.55);
        return [sx, sy, spot[2] + (end[2] - spot[2]) * go, Math.min(1, spot[3] + (end[3] - spot[3]) * go + lift * 0.3)];
      });
      return { spots, pale: go < 0.5 ? piece.pale : to[i].pale, show: (piece.show ?? 1) + ((to[i].show ?? 1) - (piece.show ?? 1)) * go };
    });
  };
};

const ink = (light: number, pale?: boolean) => tint(light > 0.85 ? WHITE : light > 0.45 ? "#b9d4ff" : pale ? "#8fbcff" : "#5b9af5");

/** What can be shown beside "Thinking": all of them, one after the other, or one of them. */
export const THINKING: [id: string, name: string, shape: Shape][] = [
  ["flow", "All of them", flowing([hypercube, knot, crystals, insideOut, rings, twister, crystal4, oneSide, bottle])],
  ...SHAPES,
];
/** A moment to begin at, so that a short thought does not show the same shape each time. */
export const anyMoment = () => Math.floor(Math.random() * SHAPES.length) * (STAYS + FLOWS);

/** Around it, for the glow. */
export const ROOM = 7;

export class ShapeDrawing {
  private glow: Glow;
  constructor(canvas: HTMLCanvasElement, private size: number) {
    this.glow = new Glow(canvas);
    this.glow.size(size + ROOM * 2, size + ROOM * 2);
  }
  draw(shape: Shape, t: number) {
    const { glow, size } = this;
    const on = glow.on;
    const half = size / 2;
    const middle = glow.wide / 2;
    // Small, thin lines vanish and many lines run together, so they are drawn by size.
    const thick = 0.75 + size / 90;
    glow.clear();
    // Round ends would show as beads where see-through pieces of one line meet.
    on.lineCap = "butt";
    const parts: { near: number; draw: () => void }[] = [];
    for (const { spots, pale, show = 1 } of shape(t)) {
      const at = spots.map(([x, y]) => [middle + x * half, middle + y * half]);
      for (let n = 1; n < spots.length; n++) {
        const near = (spots[n - 1][2] + spots[n][2]) / 2;
        const light = (spots[n - 1][3] + spots[n][3]) / 2;
        parts.push({ near, draw: () => {
          on.globalAlpha = Math.min(1, 0.24 + 0.3 * (near + 0.6) + 0.7 * light) * show;
          on.lineWidth = thick * (0.85 + 0.35 * near + 0.5 * light);
          on.strokeStyle = ink(light, pale);
          on.beginPath();
          on.moveTo(at[n - 1][0], at[n - 1][1]);
          on.lineTo(at[n][0], at[n][1]);
          on.stroke();
        } });
      }
    }
    for (const part of parts.sort((a, b) => a.near - b.near)) part.draw();
    glow.show(0.4, 3 + size / 24);
  }
}
