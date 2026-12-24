import { useEffect, useRef } from "react";
import { CodeLogo, logoSize } from "../lib/codeLogo";
import { usePref } from "../lib/prefs";

/** The logo in code, sitting behind a section. */
export function LogoBackdrop() {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [shown] = usePref("backdrop");

  useEffect(() => {
    if (!wrap.current || !canvas.current) return;
    const logo = new CodeLogo(canvas.current);
    const again = () => logo.refresh();
    for (const event of ["kyanite-accent", "kyanite-prefs", "storage"]) window.addEventListener(event, again);
    const el = wrap.current;
    const fit = () => logo.layout(logoSize(el));
    const watcher = new ResizeObserver(fit);
    watcher.observe(el);
    fit();
    logo.start();
    return () => {
      for (const event of ["kyanite-accent", "kyanite-prefs", "storage"]) window.removeEventListener(event, again);
      watcher.disconnect();
      logo.stop();
    };
  }, [shown]);

  if (shown === "off") return null;
  return (
    <div ref={wrap} className="logo-backdrop" aria-hidden="true">
      <canvas ref={canvas} />
    </div>
  );
}
