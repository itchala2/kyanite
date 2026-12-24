// The crystal spray logo's geometry, shared by the drawn logo (Sidebar's Logo)
// and the code-drawn backdrop. Keep in step with design/logos/crystal-spray.svg.
//
// The logo lives in a 64×64 box. Every blade is the same shard, pointing up
// from the origin, stretched by (sx, sy), turned by `angle` degrees and moved
// to BASE. Later blades are drawn on top of earlier ones.

export type Point = [number, number];

export interface Blade {
  angle: number;
  sx: number;
  sy: number;
  /** Fills of the dark face, the light face and the tip facet. */
  faces: [string, string, string];
}

export const BASE: Point = [32, 58];

export const BLADES: Blade[] = [
  { angle: -54, sx: 0.9, sy: 0.56, faces: ["#1b4391", "#2f6fd6", "#6ea8ff"] },
  { angle: 54, sx: 0.9, sy: 0.56, faces: ["#1b4391", "#2f6fd6", "#6ea8ff"] },
  { angle: -27, sx: 0.95, sy: 0.84, faces: ["#2f6fd6", "#5b9af5", "#a9c9ff"] },
  { angle: 27, sx: 0.95, sy: 0.84, faces: ["#2f6fd6", "#5b9af5", "#a9c9ff"] },
  { angle: 0, sx: 1.05, sy: 1.06, faces: ["#6ea8ff", "#b9d4ff", "#eef4ff"] },
];

export const SHARD: { outline: Point[]; dark: Point[]; light: Point[]; tip: Point[] } = {
  outline: [[-5, 0], [-5, -41], [1, -50], [5, -44], [5, 3], [1, 1.8]],
  dark: [[-5, 0], [-5, -41], [1, -37], [1, 1.8]],
  light: [[1, 1.8], [1, -37], [5, -44], [5, 3]],
  tip: [[-5, -41], [1, -50], [5, -44], [1, -37]],
};

/** Colour of the gaps between blades in the drawn logo. */
export const GAP = "#0b111c";

export function scaled(shape: Point[], blade: Blade): Point[] {
  return shape.map(([x, y]) => [x * blade.sx, y * blade.sy]);
}

function inside(poly: Point[], x: number, y: number) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function distance(poly: Point[], x: number, y: number) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j];
    const [bx, by] = poly[i];
    const dx = bx - ax;
    const dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

const OUTLINES = BLADES.map((blade) => scaled(SHARD.outline, blade));

/**
 * How far a point of the 64×64 box is from the logo: `d` is below zero
 * inside a blade (by its depth from that blade's edge) and above zero outside
 * (by the distance to the nearest blade). Blades in front hide those behind.
 */
export function field(x: number, y: number): { d: number; blade: number; reach: number } {
  const dx = x - BASE[0];
  const dy = y - BASE[1];
  const reach = Math.hypot(dx, dy) / 53;
  let best = Infinity;
  for (let i = BLADES.length - 1; i >= 0; i--) {
    const a = (-BLADES[i].angle * Math.PI) / 180;
    const lx = dx * Math.cos(a) - dy * Math.sin(a);
    const ly = dx * Math.sin(a) + dy * Math.cos(a);
    const far = distance(OUTLINES[i], lx, ly);
    if (inside(OUTLINES[i], lx, ly)) return { d: -far, blade: i, reach };
    best = Math.min(best, far);
  }
  return { d: best, blade: -1, reach };
}

/** Where each blade's tip is in the 64×64 box, in the order of BLADES. */
export function tips(): Point[] {
  return BLADES.map((blade) => {
    const a = (blade.angle * Math.PI) / 180;
    const [x, y] = [1 * blade.sx, -50 * blade.sy];
    return [BASE[0] + x * Math.cos(a) - y * Math.sin(a), BASE[1] + x * Math.sin(a) + y * Math.cos(a)];
  });
}

export interface Hit {
  /** Index into BLADES. */
  blade: number;
  /** 0 dark face, 1 light face, 2 tip facet. */
  face: 0 | 1 | 2;
  /** 0 at the base of the spray, about 1 at the tip of the tallest blade. */
  reach: number;
}

/**
 * Which part of the logo covers a point of the 64×64 box, if any. Points
 * within `gap` of a blade's edge belong to nothing, which keeps the blades
 * apart the way the dark outline does in the drawn logo.
 */
export function hitTest(x: number, y: number, gap = 0.9): Hit | null {
  for (let i = BLADES.length - 1; i >= 0; i--) {
    const blade = BLADES[i];
    const a = (-blade.angle * Math.PI) / 180;
    const dx = x - BASE[0];
    const dy = y - BASE[1];
    const lx = dx * Math.cos(a) - dy * Math.sin(a);
    const ly = dx * Math.sin(a) + dy * Math.cos(a);
    const outline = scaled(SHARD.outline, blade);
    const near = distance(outline, lx, ly) < gap;
    if (inside(outline, lx, ly)) {
      if (near) return null;
      const face = inside(scaled(SHARD.tip, blade), lx, ly)
        ? 2
        : inside(scaled(SHARD.dark, blade), lx, ly)
          ? 0
          : 1;
      return { blade: i, face, reach: Math.hypot(dx, dy) / 53 };
    }
    if (near) return null;
  }
  return null;
}
