import { useEffect, useRef } from "react";
import { CodeLogo, logoSize } from "../lib/codeLogo";
import { calm, usePref } from "../lib/prefs";

/** Sent when a model has been loaded: a wave of light goes through the logo. */
export const LOADED = "kyanite-loaded";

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
    const wave = () => {
      if (calm()) return;
      logo.wave();
      el.classList.remove("is-lit");
      void el.offsetWidth;
      el.classList.add("is-lit");
    };
    window.addEventListener(LOADED, wave);
    const fit = () => logo.layout(logoSize(el));
    const watcher = new ResizeObserver(fit);
    watcher.observe(el);
    fit();
    logo.start();
    return () => {
      for (const event of ["kyanite-accent", "kyanite-prefs", "storage"]) window.removeEventListener(event, again);
      window.removeEventListener(LOADED, wave);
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
