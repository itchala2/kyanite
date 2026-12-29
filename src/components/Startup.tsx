import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CodeLogo, countFrom, growing, logoSize } from "../lib/codeLogo";
import { calm, pref } from "../lib/prefs";
import { ARRIVED, arrive, dress, here, reveal, showEmpty } from "../lib/window";

// How the app opens: a cursor on the bare desktop, the logo growing out of it in code,
// a pulse of light for as long as the app needs, then the background and the app from the
// middle out, while the logo moves to its usual place behind the chat.
//
// After an update with its animation, the logo is on the screen already, drawn by the program
// that updated Kyanite. Then it is drawn here in the very same way, takes over from that one,
// and opens at once.

const CURSOR_MS = 240;
const GROW_MS = 950;
/** How far `Growing.out` has to go for the furthest character to have settled. */
const GROWN = 1.5;
/** One ring of light, middle to tips, and the rest before the next. */
const RING_MS = 1500;
const RING_OUT_MS = 800;
/** From the first ring to when the app may open, so that a quick start still has its pulse. */
const PULSE_MS = 380;
/** Everything about opening, in styles.css too. */
const OPEN_MS = 1150;
const COVERED_MS = 560;
/** How long the logo takes to come in over the one that is there. */
const BLEND_MS = 110;
/** How long the animation of an update waits for the app. */
const LATE_MS = 15_000;
/** When to say what is being waited for. */
const SLOW_MS = 10_000;

/** Set once the window has opened: a page that is loaded again is in a window already there. */
const OPENED = "kyanite.opened";

/** Whether the app opens with it. */
export const opensGrandly = () => !sessionStorage.getItem(OPENED) && (!!ARRIVED || (pref("startup") === "on" && !calm()));

const frame = () => new Promise((done) => requestAnimationFrame(done));

export function Startup({ ready, waitingFor, onDone }: { ready: boolean; waitingFor: string; onDone: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const isReady = useRef(ready);
  isReady.current = ready;
  const done = useRef(onDone);
  done.current = onDone;
  const [slow, setSlow] = useState(false);

  // The app is there from the start, only not seen: the classes hold it back.
  useLayoutEffect(() => {
    const root = document.documentElement.classList;
    root.add("is-starting");
    return () => root.remove("is-starting", "is-opening", "is-hurried");
  }, []);

  useEffect(() => {
    const el = canvas.current!;
    const main = document.querySelector<HTMLElement>(".main")!;
    const logo = new CodeLogo(el);
    const fit = () => logo.layout(logoSize(main));
    const ctx = el.getContext("2d")!;
    const timers: number[] = [];
    let next = 0;
    let began = 0;
    let last = 0;
    let opening = false;
    fit();
    ctx.clearRect(0, 0, el.width, el.height);
    window.addEventListener("resize", fit);

    const open = (hurried: boolean) => {
      if (opening) return;
      opening = true;
      const pace = hurried ? 0.4 : 1;
      const root = document.documentElement;
      root.classList.toggle("is-hurried", hurried);
      root.classList.add("is-opening");
      // Over to where the logo sits behind the chat, dimming to how it looks there, then handing over to it.
      const from = el.getBoundingClientRect();
      const to = main.getBoundingClientRect();
      const move = `translate(${to.x + to.width / 2 - from.x - from.width / 2}px, ${to.y + to.height / 2 - from.y - from.height / 2}px)`;
      const behind = pref("backdrop") === "off" ? "0" : getComputedStyle(root).getPropertyValue("--behind");
      el.animate(
        [
          { transform: "none", opacity: 1, easing: "cubic-bezier(0.45, 0, 0.2, 1)" },
          { transform: move, opacity: behind, offset: 0.76 },
          { transform: move, opacity: 0 },
        ],
        { duration: OPEN_MS * pace, fill: "forwards" },
      );
      // The frosted glass is a plain rectangle, so it is switched on once the background covers it.
      timers.push(window.setTimeout(dress, COVERED_MS * pace), window.setTimeout(() => {
        sessionStorage.setItem(OPENED, "1");
        done.current();
      }, OPEN_MS * pace));
    };

    const tick = (now: number) => {
      next = requestAnimationFrame(tick);
      if (now - last < 30) return;
      last = now;
      began ||= now;
      const t = now - began;
      const lit = t - CURSOR_MS - GROW_MS;
      if (t < CURSOR_MS) {
        const box = el.clientWidth;
        ctx.clearRect(0, 0, box, box);
        ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--kyanite-pale");
        ctx.fillRect(box / 2 - 4, box / 2 - 8, 8, 16);
      } else {
        const p = Math.min(1, (t - CURSOR_MS) / GROW_MS);
        logo.draw(now, growing({ out: GROWN * (1 - (1 - p) ** 1.7), ring: lit < 0 ? null : (lit % RING_MS) / RING_OUT_MS }));
      }
      if (lit > PULSE_MS && isReady.current) open(false);
      if (t > SLOW_MS && !opening) setSlow(true);
    };
    let gone = false;
    const whole = (now: number) => {
      next = requestAnimationFrame(whole);
      if (now - last < 30) return;
      last = now;
      logo.draw(now);
    };
    const takeOver = async (since: number) => {
      countFrom(since);
      el.style.opacity = "0";
      el.style.filter = "none";
      await showEmpty();
      if (gone) return;
      next = requestAnimationFrame(whole);
      const began = performance.now();
      while (!gone && !isReady.current && performance.now() - began < LATE_MS) await frame();
      for (let n = 0; n < 3; n++) await frame();
      if (gone) return;
      await arrive(logoSize(main));
      await el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: BLEND_MS, fill: "forwards", easing: "ease-in-out" }).finished;
      await frame();
      await here();
      if (!gone) open(false);
    };
    if (ARRIVED) void takeOver(ARRIVED);
    else
      void reveal().then(() => {
        if (!gone) next = requestAnimationFrame(tick);
      });
    const skip = () => ARRIVED || open(true);
    window.addEventListener("keydown", skip);
    window.addEventListener("pointerdown", skip);
    return () => {
      gone = true;
      cancelAnimationFrame(next);
      timers.forEach(clearTimeout);
      window.removeEventListener("resize", fit);
      window.removeEventListener("keydown", skip);
      window.removeEventListener("pointerdown", skip);
    };
  }, []);

  return (
    <>
      <div className="startup-veil" />
      <div className="startup">
        <canvas ref={canvas} aria-hidden="true" />
        {slow && (
          <p role="status">
            {waitingFor}
            <br />
            Click to open the window anyway.
          </p>
        )}
      </div>
    </>
  );
}
