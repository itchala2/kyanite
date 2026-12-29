import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

const IS_DESKTOP = "__TAURI_INTERNALS__" in window;

// The window is made hidden and bare (tauri.conf.json), so that it can open from nothing.
// If the page never gets this far, lib.rs shows it after a while.

/** Shows the window, still without its glass and shadow. */
export const reveal = () => (IS_DESKTOP ? getCurrentWindow().show().catch(() => {}) : Promise.resolve());

/** Set in a Kyanite that the animation of an update started: what its crystal's letters are counted from. */
export const ARRIVED = Number(new URLSearchParams(location.search).get("arrived")) || null;

/** Shows the window with nothing in it, over the animation. */
export const showEmpty = () => invoke("show_empty").catch(() => {});
/** Tells the animation that the crystal is drawn here too. Comes back when it is time to be seen. */
export const arrive = (size: number) => invoke("arrive", { size, scale: devicePixelRatio }).catch(() => {});
/** Tells it that it can go. Comes back once it has. */
export const here = () => invoke("here").catch(() => {});

/** Gives the window its frosted glass and its shadow. */
export const dress = () => (IS_DESKTOP ? invoke("dress").catch(() => {}) : Promise.resolve());
