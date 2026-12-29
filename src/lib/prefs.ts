import { useEffect, useState } from "react";

// How the window looks. Kept in the window's own storage. What the app acts on
// (model folders, places, tuning) is in ~/.kyanite-core/settings.json instead.

const IS_DESKTOP = "__TAURI_INTERNALS__" in window;
const CHANGED = "kyanite-prefs";

export const PREFS = {
  /** Whether Enter sends, or starts a new line (and Ctrl+Enter sends). */
  enter: { key: "kyanite.enter", fallback: "on" },
  /** Whether a very long paste becomes a file, to keep the box readable. */
  paste: { key: "kyanite.paste", fallback: "on" },
  /** Which microphone, by the id the window has for it. Empty: the one Windows uses. */
  mic: { key: "kyanite.mic", fallback: "" },
  /** The logo drawn in code behind each section. */
  backdrop: { key: "kyanite.backdrop", fallback: "on" },
  /** "calm" stops the moving backdrop and the pulses. */
  motion: { key: "kyanite.motion", fallback: "full" },
  /** The moving shape beside "Thinking", which one it is ("flow" is all of them) and how big. */
  thinking: { key: "kyanite.thinking", fallback: "on" },
  thinkingShape: { key: "kyanite.thinking.shape", fallback: "flow" },
  thinkingSize: { key: "kyanite.thinking.size", fallback: "20" },
  /** The logo growing out of nothing when the app opens. */
  startup: { key: "kyanite.startup", fallback: "on" },
  /** Kyanite blowing apart into code and coming back as the new one when it updates. Off, the installer shows a small window. */
  updating: { key: "kyanite.updating", fallback: "on" },
  /** "glass" lets the desktop show through the window; "solid" does not. */
  window: { key: "kyanite.window", fallback: "glass" },
  /** How big everything is drawn, in percent. */
  zoom: { key: "kyanite.zoom", fallback: "100" },
} as const;

export type PrefName = keyof typeof PREFS;

export function pref(name: PrefName): string {
  return localStorage.getItem(PREFS[name].key) ?? PREFS[name].fallback;
}

export function setPref(name: PrefName, value: string) {
  localStorage.setItem(PREFS[name].key, value);
  applyLook();
  window.dispatchEvent(new Event(CHANGED));
}

/** One setting, kept in step across every window. */
export function usePref(name: PrefName): [string, (value: string) => void] {
  const [value, setValue] = useState(() => pref(name));
  useEffect(() => {
    const sync = () => {
      applyLook();
      setValue(pref(name));
    };
    window.addEventListener("storage", sync);
    window.addEventListener(CHANGED, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(CHANGED, sync);
    };
  }, [name]);
  return [value, (next) => setPref(name, next)];
}

let zoomed = "100";

/** Puts the look settings on the page. Run once when a window opens, and again whenever one changes. */
export function applyLook() {
  const root = document.documentElement.classList;
  root.toggle("calm", pref("motion") === "calm");
  root.toggle("solid", pref("window") === "solid");
  const zoom = pref("zoom");
  if (IS_DESKTOP && zoom !== zoomed) {
    zoomed = zoom;
    // The window's own zoom, so the brain and everything else drawn by code scale with the rest.
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) => getCurrentWebview().setZoom(Number(zoom) / 100))
      .catch(() => {});
  }
}

/** Whether moving decoration should hold still: the setting here, or the system's own. */
export function calm() {
  return document.documentElement.classList.contains("calm") || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
