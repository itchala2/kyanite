import { type RefObject, useEffect, useRef } from "react";
import { calm } from "../lib/prefs";

/** One bar for this much sound. mic.ts measures it, 0 to 1. */
export const BAR_MS = 50;
const STEP = 4;
const THICK = 2;

/** How loud you were over the last few seconds, the newest at the right. */
export function Waves({ loud, leaving }: { loud: RefObject<number[]>; leaving: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    let frame = 0;
    let seen = -1;
    let came = 0;
    let drawn = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      const still = calm();
      // With Movement off it steps along a few times a second and does not slide.
      if (still && now - drawn < 250) return;
      drawn = now;
      const bars = loud.current;
      if (bars.length !== seen) {
        seen = bars.length;
        came = now;
      }
      const dpr = window.devicePixelRatio || 1;
      const [wide, high] = [el.clientWidth, el.clientHeight];
      if (el.width !== Math.round(wide * dpr) || el.height !== Math.round(high * dpr)) {
        el.width = Math.round(wide * dpr);
        el.height = Math.round(high * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, wide, high);
      ctx.fillStyle = getComputedStyle(el).color;
      const slid = still ? 1 : Math.min(1, (now - came) / BAR_MS);
      for (let n = 0; n * STEP < wide + STEP; n++) {
        const x = wide - THICK - (n - 1 + slid) * STEP;
        // Quiet is a dot, also from before it was listening.
        const tall = Math.max(THICK, Math.min(1, Math.sqrt(bars[bars.length - 1 - n] ?? 0) * 1.15) * high);
        ctx.globalAlpha = Math.max(0, Math.min(1, x / (wide * 0.55))) * (tall > THICK + 1 ? 1 : 0.55);
        ctx.beginPath();
        ctx.roundRect(x, (high - tall) / 2, THICK, tall, THICK / 2);
        ctx.fill();
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [loud]);
  return <canvas ref={canvas} className={`waves${leaving ? " is-leaving" : ""}`} aria-hidden="true" />;
}
