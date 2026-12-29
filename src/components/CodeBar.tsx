import { useEffect, useRef } from "react";
import { tint } from "../lib/accent";
import { CODE, WHITE, noise } from "../lib/codeLogo";
import { calm } from "../lib/prefs";

const FRAME_MS = 40;
const COL = 4;
const ROW = 6.2;

/** How far something is, as lines of tiny code. Without `value` nobody knows how far, and a light runs along it. */
export function CodeBar({ value, max = 1, rows = 3, still = false, label }: { value?: number; max?: number; rows?: number; /** Paused. */ still?: boolean; label: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const far = value === undefined ? null : Math.max(0, Math.min(1, value / (max || 1)));
  const now = useRef({ far, still });
  now.current = { far, still };
  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    let frame = 0;
    let last = 0;
    let clock = 0;
    /** What is drawn runs after what is known, which comes in steps. */
    let shown = now.current.far ?? 0;
    const tick = (at: number) => {
      frame = requestAnimationFrame(tick);
      if (at - last < FRAME_MS) return;
      const dt = Math.min(0.1, (at - last) / 1000);
      last = at;
      const { far, still } = now.current;
      const quiet = calm();
      if (!still && !quiet) clock += dt;
      shown = far === null ? 0 : quiet || far < shown ? far : shown + (far - shown) * Math.min(1, dt * 5);

      const dpr = window.devicePixelRatio || 1;
      const [wide, high] = [el.clientWidth, el.clientHeight];
      if (el.width !== Math.round(wide * dpr) || el.height !== Math.round(high * dpr)) [el.width, el.height] = [Math.round(wide * dpr), Math.round(high * dpr)];
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, wide, high);
      ctx.font = '600 6px "Cascadia Code", "Cascadia Mono", Consolas, monospace';
      ctx.textBaseline = "middle";
      ctx.textAlign = "center";
      const count = Math.floor(wide / COL);
      for (let row = 0; row < rows; row++)
        for (let i = 0; i < count; i++) {
          // A ragged edge that still flickers, and settled code behind it.
          const spot = (i + noise(i * 3 + row * 17) * 2.4) / count;
          const passing = quiet ? 0.5 : Math.max(0, 1 - Math.abs(((clock * 0.6) % 1.4) - 0.2 - i / count) * 6);
          const lit = far === null ? passing : far >= 1 ? 1 : Math.max(0, Math.min(1, (shown * 1.03 - spot) * count * 0.35));
          const edge = far !== null && lit > 0 && lit < 1;
          const ch = CODE[(i + row * 41 + (edge ? Math.floor(clock * 24) : 0)) % CODE.length];
          if (ch === " " && !edge) continue;
          const run = 0.72 + 0.28 * Math.sin(i * 0.16 - clock * 4 + row);
          ctx.globalAlpha = (lit ? 0.3 + 0.7 * lit * run : 0.22) * (still ? 0.6 : 1);
          ctx.fillStyle = edge ? WHITE : tint(lit ? "#8fbcff" : "#5b9af5");
          ctx.fillText(ch === " " ? "=" : ch, i * COL + COL / 2, high / 2 + (row - (rows - 1) / 2) * ROW);
        }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [rows]);
  return (
    <div className="code-bar" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={far === null ? undefined : Math.floor(far * 100)}>
      <canvas ref={canvas} style={{ height: Math.ceil(rows * ROW) + 2 }} aria-hidden="true" />
    </div>
  );
}
