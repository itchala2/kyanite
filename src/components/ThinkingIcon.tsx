import { useEffect, useRef } from "react";
import { calm } from "../lib/prefs";
import { ROOM, ShapeDrawing, THINKING, anyMoment } from "../lib/shapes";

const FRAME_MS = 24;

/** One of the shapes, turning. `shape` is an id in THINKING. */
export function ThinkingIcon({ shape, size, first = false }: { shape: string; size: number; /** Begins at the first shape, and not at any of them. */ first?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const drawing = new ShapeDrawing(canvas.current!, size);
    const draw = (THINKING.find(([id]) => id === shape) ?? THINKING[0])[2];
    let clock = first ? 0.9 : anyMoment() + 0.9;
    let last = 0;
    let frame = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - last < FRAME_MS) return;
      if (!calm()) clock += Math.min(0.1, (now - last) / 1000);
      last = now;
      drawing.draw(draw, clock);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [shape, size, first]);
  return <canvas ref={canvas} className="thinking-icon" style={{ margin: -ROOM, width: size + ROOM * 2, height: size + ROOM * 2 }} aria-hidden="true" />;
}
