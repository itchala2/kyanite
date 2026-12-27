import { invoke } from "@tauri-apps/api/core";
import { Effect } from "@tauri-apps/api/window";
import { getAllWebviewWindows, WebviewWindow } from "@tauri-apps/api/webviewWindow";
import type { Tab } from "../components/SettingsPage";
import type { Attachment, Chat, Settings, Skill } from "./api";

// Chats in windows of their own. Each is the same page opened with `?chat=<id>`, which then
// shows that chat alone. A chat is only ever open in one window, so two never save over each other.

const IS_DESKTOP = "__TAURI_INTERNALS__" in window;
const NAME = "chat-";

/** The chat this window is for, or null in the main one. */
export const POPPED = new URLSearchParams(window.location.search).get("chat");

export interface Draft {
  text: string;
  files: Attachment[];
  skills: Skill[];
}

/** Said while a reply was being written, so it waits its turn. `now`: it goes in at the next chance there is. */
export interface Queued extends Draft {
  id: string;
  now?: boolean;
}

/** What the windows tell each other. */
export type News =
  /** A chat was saved or deleted. */
  | { type: "lines" }
  | { type: "settings"; settings: Settings }
  /** A new window asks for its chat, and gets it as it stands in the main one. */
  | { type: "want"; id: string }
  | { type: "take"; id: string; chat: Chat; draft?: Draft; picked: string | null }
  /** Changes made in the list to a chat that is open elsewhere. */
  | { type: "amend"; id: string; change: Partial<Chat> }
  /** A window of its own closes: its chat, and what was half typed in it. */
  | { type: "back"; id: string; chat: Chat; draft?: Draft }
  /** A reply is being written in a window of its own, or no longer. */
  | { type: "busy"; id: string; on: boolean }
  /** The main window is to show this. */
  | { type: "show-settings"; tab?: Tab }
  | { type: "show-chat"; id: string; answer: boolean };

const line = new BroadcastChannel("kyanite-core");
export const tellWindows = (news: News) => line.postMessage(news);
export function onNews(hear: (news: News) => void) {
  const on = (e: MessageEvent<News>) => hear(e.data);
  line.addEventListener("message", on);
  return () => line.removeEventListener("message", on);
}

/** Opens a chat in its own window. */
export function popOut(id: string, title: string) {
  // The look has to match what `dress` in lib.rs gives the main window.
  return new WebviewWindow(NAME + id, {
    url: `index.html?chat=${id}`,
    title,
    width: 760,
    height: 780,
    minWidth: 520,
    minHeight: 420,
    decorations: false,
    transparent: true,
    shadow: true,
    dragDropEnabled: false,
    windowEffects: { effects: [Effect.Acrylic], color: [8, 24, 66, 64] },
  });
}

/** The chats that have a window of their own now. */
export async function chatWindows(): Promise<{ id: string; window: WebviewWindow }[]> {
  if (!IS_DESKTOP) return [];
  return (await getAllWebviewWindows()).filter((w) => w.label.startsWith(NAME)).map((window) => ({ id: window.label.slice(NAME.length), window }));
}

export async function bringForward(label: string) {
  // It may be away in the system tray.
  if (label === "main") return invoke<void>("back");
  const window = await WebviewWindow.getByLabel(label);
  await window?.unminimize();
  await window?.setFocus();
}
export const windowOf = (id: string) => NAME + id;
