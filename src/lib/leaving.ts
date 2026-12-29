import { invoke } from "@tauri-apps/api/core";
import { api } from "./api";
import { DRIFT_KEY, KEY } from "./accent";
import { logoSize } from "./codeLogo";
import { calm, pref } from "./prefs";

// How the window gives way to the animation of an update: it holds still, tells where every
// letter on it is, and is swapped for a picture of itself. The rest is in src/updating.

/** Some letters of the same look, each with where its middle is in the window. */
export interface Run {
  font: string;
  colour: string;
  at: [string, number, number][];
}

/** What the animation has to know about the window. Everything is in the window's own pixels. */
export interface Page {
  zoom: number;
  /** The colour of the app, as it is kept. */
  look: Record<string, string>;
  /** The logo behind the chat, if it shows, by its middle. */
  logo: { x: number; y: number; size: number } | null;
  /** How big the logo will be as the new Kyanite opens. */
  opens: number;
  letters: Run[];
}

const wanted = () => pref("updating") === "on" && !calm();
/** The most letters taken along. More than this nobody can tell apart. */
const MOST = 3500;
/** The window as it opens, in tauri.conf.json. */
const OPENS = { width: 1180, height: 800 };

const prepare = () => invoke("prepare_animation").catch(() => {});

/** Fetches the update, with the animation made ready meanwhile. A quick download is over before the page hears of it, so this does not wait for that. */
export function startUpdate() {
  if (wanted()) void prepare();
  return api.startUpdate();
}

export function followUpdate(stage?: string) {
  if (stage === "fetching" && wanted()) void prepare();
  if (stage === "idle") void invoke("drop_animation").catch(() => {});
}

/** The part of the window an element can be seen in. */
function clipOf(el: Element | null, known: Map<Element, DOMRect>): DOMRect {
  if (!el) return new DOMRect(0, 0, innerWidth, innerHeight);
  const before = known.get(el);
  if (before) return before;
  let clip = clipOf(el.parentElement, known);
  if (getComputedStyle(el).overflow !== "visible") {
    const box = el.getBoundingClientRect();
    const [left, top] = [Math.max(clip.left, box.left), Math.max(clip.top, box.top)];
    clip = new DOMRect(left, top, Math.max(0, Math.min(clip.right, box.right) - left), Math.max(0, Math.min(clip.bottom, box.bottom) - top));
  }
  known.set(el, clip);
  return clip;
}

function letters(): Run[] {
  const out: Run[] = [];
  const known = new Map<Element, DOMRect>();
  const range = document.createRange();
  const walk = document.createTreeWalker(document.getElementById("root")!, NodeFilter.SHOW_TEXT);
  let count = 0;
  for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
    const el = node.parentElement;
    if (!el || !node.data.trim()) continue;
    const clip = clipOf(el, known);
    const within = (box: DOMRect) => box.width > 0 && box.right > clip.left && box.left < clip.right && box.bottom > clip.top && box.top < clip.bottom;
    range.selectNodeContents(node);
    if (!within(range.getBoundingClientRect()) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const css = getComputedStyle(el);
    const run: Run = { font: `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`, colour: css.color, at: [] };
    for (let n = 0; n < node.data.length; n++) {
      if (!node.data[n].trim()) continue;
      range.setStart(node, n);
      range.setEnd(node, n + 1);
      const box = range.getBoundingClientRect();
      // The rest of a long text further down cannot be seen either.
      if (box.top > clip.bottom) break;
      if (within(box)) run.at.push([node.data[n], box.x + box.width / 2, box.y + box.height / 2]);
    }
    count += run.at.length;
    if (run.at.length) out.push(run);
  }
  if (count > MOST) for (const run of out) run.at = run.at.filter(() => Math.random() < MOST / count);
  return out;
}

function about(): Page {
  const zoom = Number(pref("zoom")) / 100;
  const main = document.querySelector<HTMLElement>(".main");
  const canvas = main?.querySelector<HTMLElement>(".logo-backdrop canvas");
  const box = canvas?.checkVisibility({ opacityProperty: true }) ? canvas.getBoundingClientRect() : null;
  const top = document.querySelector<HTMLElement>(".titlebar")?.offsetHeight ?? 0;
  const side = document.querySelector<HTMLElement>(".sidebar")?.offsetWidth ?? 0;
  return {
    zoom,
    look: Object.fromEntries([KEY, DRIFT_KEY].flatMap((key) => (localStorage.getItem(key) === null ? [] : [[key, localStorage.getItem(key)!]]))),
    logo: box && { x: box.x + box.width / 2, y: box.y + box.height / 2, size: box.width },
    opens: logoSize({ clientWidth: OPENS.width / zoom - side, clientHeight: OPENS.height / zoom - top }),
    letters: letters(),
  };
}

/** Puts the animation in place of this window, if it is wanted and works out. The app closes either way. */
export async function giveWay() {
  if (!wanted() || document.hidden) return;
  // Most often it is there already, and then this does nothing.
  await prepare();
  const root = document.documentElement.classList;
  // Nothing in it moves from here on.
  root.add("away");
  const frame = () => new Promise((done) => (requestAnimationFrame(done), setTimeout(done, 200)));
  for (let n = 0; n < 3; n++) await frame();
  const covered = await invoke<boolean>("hand_over", { page: about() }).catch(() => false);
  if (!covered) root.remove("away");
}
