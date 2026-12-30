import { invoke } from "@tauri-apps/api/core";
// The window's line to its own local endpoint (src-tauri/src/server.rs).

import { asOffered, type Offered } from "./tools";
import { workWords } from "./work";

const URL = "http://127.0.0.1:47700/api";

/** Models on this computer's own engine have this as their place. */
export const HERE = "here";

export interface Model {
  place: string;
  placeLabel: string;
  id: string;
  name: string;
  size?: number;
  /** null: it is not known whether it can see pictures. */
  vision: boolean | null;
  /** What its file says it is made like. Empty, or left out, when that is not known. */
  family?: string;
  /** In the safetensors format, which the engine cannot read: it can be looked at and not used. */
  raw?: { files: number; context: number | null };
  /** Made of experts, of which it uses a few at a time. */
  experts?: boolean;
  /** What guesses ahead for it: part of the model, or a file beside it. */
  guess?: "inside" | "file" | null;
  /** What that file is called. */
  helper?: string | null;
}

/** The models that can be talked to. */
export const usable = (models: Model[]) => models.filter((m) => !m.raw);


/** An add-on for a model. */
export interface Lora {
  path: string;
  name: string;
  size: number;
  family: string;
  /** The model it was made for, when its file says. */
  base: string;
}

export interface Models {
  models: Model[];
  loras: Lora[];
  offline: string[];
}

/** How much memory the loaded model takes, in bytes. null: Windows does not say. */
export interface Loaded {
  cards: string[];
  total: number;
  /** Of the graphics card's own memory: this model's part, and everything on it. */
  card: number | null;
  all: number | null;
  /** Ordinary memory the card has had to borrow. */
  lent: number | null;
  ram: number | null;
}

/** The card had no room for all that was put on it. A little is always lent, and a model whose layers are all
 *  split (`layers` is null) keeps the rest in such memory on purpose. The engine's own fitting leaves 1 GB free. */
export const spilled = (now: Loaded, gpu: EngineStatus["gpu"] | undefined) => !!gpu?.layers && (now.lent ?? 0) > 400e6 && now.total - (now.all ?? 0) < 700e6;

export interface Skill {
  /** The folder it is in. */
  id: string;
  name: string;
  about: string;
  files: string[];
  scripts: boolean;
  foreign: boolean;
  by_hand: boolean;
}

export interface Shelf {
  path: string;
  label: string;
  own: boolean;
  added: boolean;
  on: boolean;
  skills: Skill[];
}

/** A skill as it was when a model was given it. */
export interface Given {
  id: string;
  name: string;
  text: string;
  files: string[];
}

/** The folder a chat works in. */
export interface Work {
  folder: string;
  /** "ask" before changes and commands, "edits" goes ahead with changes, "all" with everything. */
  mode: Mode;
  /** Commands that need no asking any more. */
  allowed: string[];
  notes?: { file: string; text: string } | null;
  top?: string[];
  system?: string;
}
export type Mode = "ask" | "edits" | "all";

/** What a change did to each file. `text` is left out for a file that is not text. */
export interface Shown {
  files: { path: string; before: Side | null; after: Side | null }[];
  more: number;
  missed: string[];
  undone: boolean;
}
type Side = { text?: string; bytes?: number; big?: boolean };

export interface Format {
  kind: "json" | "schema" | "grammar";
  text: string;
}

/** A whole setup to switch a chat to. */
export interface Preset {
  id: string;
  name: string;
  /** `place::id`, or null to leave the model as it is. */
  model: string | null;
  system: string;
  effort: string;
  temperature: number | null;
  maxTokens: number | null;
  sampling: Sampling;
  stop: string[];
  format: Format | null;
  tools: string[];
  /** Skills that stay on, by id. */
  skills: string[];
}

export interface Share {
  on: boolean;
  port: number;
  key: string;
  load: boolean;
  sites: string[];
  network: boolean;
  detailed: boolean;
  hide: boolean;
}

export interface Door {
  address: string | null;
  network: string | null;
  problem: string | null;
  log: { at: number; method: string; path: string; model: string; status: number; ms: number; sent: number; asked?: string; answer?: string }[];
}

export interface EngineStatus {
  stage: "idle" | "loading" | "ready" | "failed";
  model: string | null;
  problem: string | null;
  /** What the engine says about the model, once it is loaded. */
  info: Info | null;
  /** The llama.cpp it runs on. One put in place since is used from the next load on. */
  version: string | null;
  /** How much of it is on the graphics card, and how many of its layers out of how many. */
  gpu: { percent: number; layers: [number, number] | null } | null;
  /** The helper file, if it was made for another model. Then nothing guesses ahead. */
  misfit: string | null;
}

/** The engine you added that is running, or on its way. */
export interface OtherStatus {
  id: string | null;
  stage: EngineStatus["stage"];
  problem: string | null;
  address: string;
}

export interface Info {
  context: number;
  sees: boolean;
  hears: boolean;
  thinks: boolean;
  /** Whether it was made to use tools. */
  tools: boolean;
  /** Its own levels of effort, if it was made with any. */
  efforts: string[];
}

/** The engines there are for this PC. */
export interface EngineKinds {
  available: boolean;
  fits: string;
  /** The one that is here, where that is known. */
  now: string | null;
  kinds: { id: string; size: number }[];
  /** The version of llama.cpp in use, and the one this Kyanite was tested with. */
  build: string | null;
  tested: string;
  /** Versions that are still here: the one before it, and the one that was gone back from. */
  before: string | null;
  after: string | null;
}

/** The newest llama.cpp there is. */
export interface NewEngine {
  build: string;
  newer: boolean;
  /** Whether it can run the model that was asked about. Null when that could not be told. */
  knows: boolean | null;
  kind: string;
  /** Null when it is here already. */
  size: number | null;
}

export interface Overview {
  engine: EngineStatus;
  other: OtherStatus;
  /** Where the engine is, or null when there is none. */
  installed: string | null;
  /** The folder everything is kept in. */
  home: string;
  /** Goes up whenever something about a tool server changes. */
  tools: number;
  /** Kyanite Prism is open on this PC. */
  prism: boolean;
  /** Whether what is said can be written down, and if not, why. `live`: the words come while you speak. */
  speech: { installed: boolean; problem: string | null; live: boolean };
  /** The engine being fetched, if `kind` is set. `auto`: it came with an update of Kyanite. */
  setup: { kind: string | null; build: string; auto: boolean; done: number; total: number; unpacking: boolean; problem: string | null };
  /** `found` is a newer version. `page` is null in a copy that was not told where updates are. */
  update: { now: string; found: string | null; stage: "idle" | "looking" | "fetching" | "ready"; done: number; total: number | null; newest: boolean; problem: string | null; page: string | null };
  /** Models on their way here. */
  downloads: Download[];
  /** Commands models left running. */
  running: { id: string; chat: string; command: string }[];
}

/** A model on Hugging Face, as it shows in the list. */
export interface Found {
  /** `maker/name` */
  id: string;
  /** Who put it there. */
  maker: string;
  /** Who made it, when `maker` only turned it into this format. */
  by: string | null;
  name: string;
  downloads: number;
  likes: number;
  updated: string;
  /** Only for people with an account there. */
  gated: boolean;
  license: string;
  family: string | null;
  /** How many numbers it is made of. */
  weights: number | null;
  /** How big its file is, when there are few enough to be alike. */
  file: number | null;
  /** It uses only some of its parts for each word. */
  sparse: boolean;
  context: number | null;
  sees: boolean;
  tools: boolean;
  reasons: boolean;
  /** Whether the engine here knows this kind. null: it cannot be told. */
  runs: boolean | null;
}

/** One way a model was squeezed, which is what is downloaded. */
export interface Version {
  name: string;
  /** `Q4_K_M`. Empty when its name does not say. */
  kind: string;
  bits: number;
  size: number;
  pieces: { path: string; size: number }[];
  /** Whether the engine here can read it. null: it cannot be told. */
  runs: boolean | null;
  /** How much of it is a table that stays on the drive and takes no memory. null: none that is known of. */
  table: number | null;
  /** What lets it see pictures. */
  eyes: { path: string; size: number } | null;
}

export interface Page extends Found {
  versions: Version[];
  /** What its maker wrote about it. */
  words: string;
  /** It has safetensors files. */
  raw: boolean;
}

export interface Download {
  id: string;
  model: string;
  name: string;
  stage: "waiting" | "fetching" | "checking" | "paused" | "failed" | "done";
  done: number;
  total: number;
  /** Bytes a second. */
  speed: number;
  problem: string | null;
  /** What it is called among the models here, once it is done. */
  file: string;
  /** It only helps a model along. */
  helper: boolean;
}

/** What this PC has, in bytes. 0: not known, or none. */
export interface Room {
  card: number;
  memory: number;
  folders: { path: string; free: number | null }[];
}

/** An MCP server: a program to start, or an address. */
export interface Server {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  /** Whether new chats start with it. */
  on: boolean;
  /** By tool: "allow", "ask" or "off". */
  rules: Record<string, string>;
}

export interface Tool {
  name: string;
  title: string | null;
  about: string | null;
  schema: unknown;
  /** It says of itself that it changes nothing. */
  reads: boolean;
}

export interface ServerState {
  stage: "connecting" | "ready" | "failed";
  problem: string | null;
  tools: Tool[];
  log: string[];
}

export interface Place {
  id: string;
  label: string;
  base_url: string;
  api_key_env: string;
  /** Its key is kept in Windows' own store for passwords. */
  key: boolean;
  /** An engine you added, and not one of the other places. */
  engine: boolean;
  /** What starts it. Empty: you do. */
  command: string;
}

export interface Tuning {
  expert_cache: boolean;
  guess: boolean;
  /** A helper file you chose. Empty: the one beside the model, if there is one. */
  helper: string;
  context: number | null;
  gpu_layers: number | null;
  small_memory: boolean;
  extra: string;
  loras: { path: string; strength: number }[];
}

export interface Prompt {
  id: string;
  name: string;
  text: string;
}

export interface Settings {
  model_folders: string[];
  places: Place[];
  tuning: Record<string, Tuning>;
  engine_path: string;
  context: number;
  sleep_minutes: number;
  defaults: { system: string; effort: string; temperature: number | null; max_tokens: number | null };
  prompts: Prompt[];
  servers: Server[];
  skills: { linked: string[]; off: string[]; auto: boolean };
  presets: Preset[];
  share: Share;
  work: { mode: Mode; recent: string[]; turns: number; patience: number };
  /** Keeps the speech model loaded for as long as the app is open. */
  speech_keep: boolean;
  /** Condenses a chat by itself when the model's memory is nearly full. */
  condense: boolean;
  update_look: boolean;
  /** Closing the window leaves the app running, with an icon in the system tray. */
  keep_running: boolean;
  /** A folder with a speech model of your own. Empty: the one that comes with the app. */
  speech_model: string;
  /** Shows the chats in Kyanite Prism while that is open. Saved under the name that app had before. */
  kyanite: boolean;
}

/** Something put in a chat along with the words. */
export interface Attachment {
  name: string;
  kind: "text" | "image" | "audio";
  /** The words themselves, or a data URL. */
  data: string;
  pages?: number;
  note?: string;
  /** The file as it was, kept whole. A model never gets this one. */
  original?: { id: string; name: string };
}

/** The finer controls over how words are picked. null leaves it to the model. */
export interface Sampling {
  top_p: number | null;
  top_k: number | null;
  min_p: number | null;
  repeat_penalty: number | null;
  seed: number | null;
  repeat_last_n: number | null;
  presence_penalty: number | null;
  frequency_penalty: number | null;
  dry_multiplier: number | null;
  dry_allowed_length: number | null;
  dry_penalty_last_n: number | null;
  xtc_probability: number | null;
  xtc_threshold: number | null;
  typical_p: number | null;
}

/** One use of a tool. */
export interface Call {
  id: string;
  /** What the model calls the tool. */
  name: string;
  /** The tool's own name, and its server's, as they were then. Empty: the model made the tool up. */
  tool: string;
  server: string;
  /** What it was given, as the model wrote it: JSON. */
  args: string;
  state: "waiting" | "asking" | "running" | "done" | "failed" | "refused" | "stopped";
  result?: string;
  images?: string[];
  /** How many files it changed, which can be undone. */
  files?: number;
  undone?: boolean;
  /** The folder has too many files for all it did to be known. */
  partial?: boolean;
  /** Asked about because the file it changes can start programs by itself. */
  touchy?: boolean;
  /** Said long ago, and no longer sent, to make room. */
  dropped?: boolean;
}

/** What a model wrote before it turned to tools, and the tools. */
export interface Step {
  text: string;
  thinking?: string;
  calls: Call[];
  /** What you added while it was at work, which it was told after these. */
  said?: Message[];
}

/** One reply a model gave. */
export interface Take {
  /** What came before `text`, when it used tools. */
  steps?: Step[];
  text: string;
  thinking?: string;
  /** Which model wrote it. */
  model?: { place: string; id: string; name: string };
  stats?: { tokens: number; perSecond: number; context?: number };
  problem?: string;
  /** Something worth knowing about how it was asked or ended. */
  note?: string;
  stopped?: boolean;
  /** While it reads what it was sent: how much of it, in percent. */
  reading?: number;
}

export interface Message extends Take {
  role: "user" | "assistant";
  files?: Attachment[];
  /** From before there were files: data URLs. */
  images?: string[];
  /** The skills you picked for this message. */
  skills?: Given[];
  /** What Kyanite Prism had to say to the model along with your words. Saved under the name that app had before. */
  kyanite?: string;
  /** Every reply given to the same question, when it was asked again. `at` is the one shown. */
  takes?: Take[];
  at?: number;
}

export interface Chat {
  id: string;
  title: string;
  created: number;
  updated: number;
  pinned?: boolean;
  /** Kept, but not in the list. */
  archived?: boolean;
  /** Made out of another chat, and still by its name: the next thing said gives it its own. */
  unnamed?: boolean;
  messages: Message[];
  system: string;
  temperature: number | null;
  maxTokens: number | null;
  /** "auto", "off" or how hard to think. */
  effort: string;
  sampling: Sampling;
  /** The tool servers this chat has on, by id. */
  tools: string[];
  /** Words that end a reply. */
  stop: string[];
  /** The shape every reply has to have. */
  format: Format | null;
  /** Skills that are on for the whole chat. */
  skills: Given[];
  work: Work | null;
  /** What was said before message `upTo` is sent as this summary, to make room. Nothing is deleted. */
  condensed?: Condensed;
}

export interface Condensed {
  upTo: number;
  summary: string;
  /** How many tokens what it stands for took, and how many it takes itself. Not known for older ones. */
  tokens?: number;
  takes?: number;
}

export interface ChatLine {
  id: string;
  title: string;
  updated: number;
  pinned: boolean;
  archived: boolean;
  /** The folder it works in. */
  folder: string | null;
  size: number;
}

export interface Count {
  exact: boolean;
  total?: number | null;
  parts?: Record<string, number>;
}

/** The key to the endpoint, which only our own window is given. */
let pass: Promise<string> | undefined;
async function reach(path: string, how: RequestInit = {}): Promise<Response> {
  pass ??= invoke<string>("pass");
  return fetch(URL + path, { ...how, headers: { ...(how.headers as Record<string, string>), "X-Kyanite": await pass } });
}

async function call<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", signal?: AbortSignal): Promise<T> {
  const answer = await reach(path, {
    method,
    signal,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const said = await answer.json().catch(() => ({}));
  if (!answer.ok) throw new Error(said.error ?? `Something went wrong (${answer.status}).`);
  return said;
}

export const api = {
  beginSpeech: () => call<{ recording: number }>("/speech/begin", {}),
  /** Hands over the next bit of a recording, and gives everything heard in it so far. */
  hear: async (recording: number, sound: Float32Array<ArrayBuffer>, end: boolean): Promise<string> => {
    const answer = await reach(`/speech/${recording}${end ? "?end" : ""}`, { method: "POST", body: sound });
    const said = await answer.json().catch(() => ({}));
    if (!answer.ok) throw new Error(said.error ?? "What you said could not be turned into text.");
    return said.text;
  },
  /** Passes on what happens in a chat to Kyanite Prism, if that is open. `context`: what it wants the model to know. */
  tellPrism: (event: Record<string, unknown>) => call<{ context: string | null }>("/prism", event),
  overview: () => call<Overview>("/state"),
  models: () => call<Models>("/models"),
  modelsHere: () => call<Models>("/models/here"),
  loaded: () => call<Loaded>("/loaded"),
  skills: () => call<Shelf[]>("/skills"),
  skillText: (id: string, whole = false) => call<{ text: string }>("/skills/text", { id, whole }),
  skillFile: (id: string, file: string) => call<{ text: string }>("/skills/file", { id, file }),
  saveSkill: (skill: { id?: string; name: string; about: string; text: string }) => call<{ id: string }>("/skills/save", skill),
  copySkill: (from: string) => call<{ count: number }>("/skills/copy", { from }),
  removeSkill: (id: string) => call("/skills/remove", { id }),
  work: (what: { chat: string; call: string; folder: string; tool: string; args: unknown; room: number }, signal: AbortSignal) =>
    call<{ text: string; images: string[]; failed: boolean; files?: number; partial?: boolean }>("/work/call", what, "POST", signal),
  aboutFolder: (folder: string) => call<Pick<Work, "folder" | "notes" | "top" | "system">>("/work/about", { folder }),
  previewWork: (folder: string, tool: string, args: unknown) => call<Shown>("/work/preview", { folder, tool, args }),
  changed: (chat: string, id: string) => call<Shown>("/work/change", { chat, call: id }),
  undo: (chat: string, id: string, back: boolean, anyway = false) => call<{ done: boolean; since?: string[] }>("/work/undo", { chat, call: id, back, anyway }),
  stopCommand: (chat: string, id: string) => call("/work/stop", { chat, id }),
  share: () => call<Door>("/share"),
  clearShareLog: () => call("/share/clear", {}),
  newKey: () => call<{ key: string }>("/share/key", {}),
  sent: (chat: string) => call<{ asked: unknown; text: string | null }>(`/sent/${chat}`),
  engineKinds: () => call<EngineKinds>("/setup"),
  startEngineSetup: (kind: string, newest = false) => call("/setup/start", { kind, newest }),
  /** Asks GitHub for the newest one. With a kind of model or a way of squeezing, also whether it knows those. */
  newestEngine: (family = "", squeezed = "") => call<NewEngine>("/setup/look", { family, squeezed }),
  /** Back to the version before, or with `on` to the one gone back from. */
  turnEngine: (on: boolean) => call("/setup/turn", { on }),
  engineSeen: () => call("/setup/seen", {}),
  stopEngineSetup: () => call("/setup/stop", {}),
  lookForUpdate: () => call("/update/look", {}),
  findModels: (find: string, sort: string, next = "") => call<{ models: Found[]; next: string | null }>("/hub/search", { find, sort, next }),
  someModels: (ids: string[]) => call<{ models: Found[] }>("/hub/some", ids),
  hubModel: (id: string) => call<Page>("/hub/model", { id }),
  face: async (maker: string): Promise<Blob> => {
    const answer = await reach(`/hub/face/${encodeURIComponent(maker)}`);
    if (!answer.ok) throw new Error("No picture.");
    return answer.blob();
  },
  room: () => call<Room>("/downloads/room"),
  startDownload: (what: { model: string; version: string; eyes: boolean; folder: string }) => call("/downloads/start", what),
  download: (does: "pause" | "resume" | "remove", id: string) => call(`/downloads/${does}`, { id }),
  /** Fetches it. It goes in when the app closes. */
  startUpdate: () => call("/update/start", {}),
  stopUpdate: () => call("/update/stop", {}),
  storage: () => call<Record<"chats" | "files" | "undo" | "engine" | "speech" | "skills" | "models", number>>("/storage"),
  clearUndo: () => call("/storage/clear-undo", {}),
  exportMany: (files: { name: string; text: string }[]) => call<{ saved: number }>("/export-many", { files }),
  log: () => call<string[]>("/log"),
  settings: () => call<Settings>("/settings"),
  /** Changes the parts given and leaves the rest. */
  saveSettings: (settings: Partial<Settings>) => call<Settings>("/settings", settings),
  /** Asks for a folder, or with `kind` for a file whose name ends in that. */
  pick: (title: string, kind?: string) => call<{ path: string | null }>("/pick", { title, kind }),
  load: (model: string) => call("/load", { model }),
  unload: () => call("/unload", {}),
  startEngine: (id: string) => call("/other/start", { id }),
  stopEngine: () => call("/other/stop", {}),
  engineLog: () => call<string[]>("/other/log", {}),
  /** Starts it and has it say something. Takes as long as that takes. */
  testEngine: (id: string) => call<{ models: string[]; address: string }>("/other/test", { id }),
  findHelper: (model: string) => call<{ helper: { name: string; size: number } | null }>("/helper/look", { model }),
  getHelper: (model: string) => call("/helper/get", { model }),
  chats: (find = "") => call<ChatLine[]>(`/chats?find=${encodeURIComponent(find)}`),
  count: (model: string, messages: unknown[], tools: Offered[], texts: Record<string, string>) => call<Count>("/count", { model, messages, tools: asOffered(tools), texts }),
  tools: () => call<Record<string, ServerState>>("/tools"),
  /** Starts these servers if need be, and waits up to so many seconds for them. */
  toolsReady: (ids: string[], wait = 0) => call<Record<string, ServerState>>("/tools/ready", { ids, wait }),
  restartTools: (id: string) => call("/tools/restart", { id }),
  callTool: (server: string, tool: string, args: unknown, signal: AbortSignal) => call<{ text: string; images: string[]; failed: boolean }>("/tools/call", { server, tool, args }, "POST", signal),
  /** Keeps the key of a place, or forgets it when it is empty. */
  placeKey: (id: string, key: string) => call("/places/key", { id, key }),
  /** Asks a place for its models. Fails with why it gave none. */
  placeCheck: (id: string) => call<{ models: number }>("/places/check", { id }),
  answerNow: (id: string) => call<{ done: boolean }>("/answer-now", { id }),
  /** Asks where to put it, and saves it there. */
  save: (name: string, what: { text: string } | { data: string } | { file: string }) => call<{ saved: boolean }>("/save", { name, ...what }),
  /** Keeps a file put in a chat, whole. Gives its id. */
  keep: async (file: Blob): Promise<string> => {
    const answer = await reach("/files", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file });
    if (!answer.ok) throw new Error("The file could not be kept.");
    return (await answer.json()).id;
  },
  kept: async (id: string): Promise<Blob> => {
    const answer = await reach(`/files/${id}`);
    if (!answer.ok) throw new Error("The original of that file is not kept any more.");
    return answer.blob();
  },
  openLink: (url: string) => call("/open-link", { url }),
  touchy: (folder: string, args: unknown) => call<{ touchy: boolean }>("/work/touchy", { folder, args }).then((s) => s.touchy, () => false),
  openFolder: (what: "" | "logs" | "skills" | "chats" = "") => call("/open-folder", { what }),
  chat: (id: string) => call<Chat>(`/chats/${id}`),
  saveChat: (chat: Chat) => call(`/chats/${chat.id}`, chat, "PUT"),
  removeChat: (id: string) => call(`/chats/${id}`, undefined, "DELETE"),
};

/**
 * Tells thinking from answer in text written so far. Most models have it told apart by the engine;
 * others write it between <think> tags, and some leave out the opening one.
 */
export function apart(text: string): { thinking: string; answer: string } {
  const open = /^\s*<think(?:ing)?>/.exec(text);
  const close = /<\/think(?:ing)?>/.exec(text);
  if (close) return { thinking: text.slice(open ? open[0].length : 0, close.index).trim(), answer: text.slice(close.index + close[0].length).trimStart() };
  if (open) return { thinking: text.slice(open[0].length).trimStart(), answer: "" };
  // The start of a tag still being written is not shown as if it were the answer.
  return { thinking: "", answer: /^\s*<(t(h(i(n(k(i(n(g)?)?)?)?)?)?)?)?$/.test(text) ? "" : text };
}

/** The words of a message, with the words of its files in front. */
export function wording(message: Message): string {
  const files = (message.files ?? []).filter((f) => f.kind === "text").map((f) => `<file name="${f.name.replace(/"/g, "'")}">\n${f.data}\n</file>`);
  const told = message.kyanite && `<from_prism>\n${message.kyanite}\n</from_prism>`;
  return [...files, ...(message.skills ?? []).map(skillWords), message.text, told].filter(Boolean).join("\n\n");
}

/** A skill as a model reads it. */
export const skillWords = (skill: Given) =>
  `<skill name="${skill.name.replace(/"/g, "'")}" folder="${skill.id}">\nThe user wants you to follow these instructions.\n\n${skill.text}${skill.files.length ? `\n\nFiles that come with it, to be read with read_skill_file when you need them: ${skill.files.slice(0, 60).join(", ")}` : ""}\n</skill>`;

export const standing = (chat: Chat) =>
  [chat.system.trim(), chat.work && workWords(chat.work), ...chat.skills.map(skillWords), chat.condensed && `Summary of the conversation before this point:\n${chat.condensed.summary}`].filter(Boolean).join("\n\n");

/** What a tool said, cut down to what the model has room for. All of it stays in the chat. */
export function resultFor(call: Call, room: number): string {
  if (call.state === "refused") return "The user did not allow this. Do not try it again. Carry on without it, or ask them.";
  if (call.result === undefined) return "This was stopped before it was done.";
  if (call.dropped) return "[Left out to save room. Use the tool again if you still need this.]";
  const said = (call.undone ? "[The user has undone this change since.]\n" : "") + (call.result || (call.images?.length ? "Done. The picture follows." : "Done. It said nothing."));
  return said.length > room ? `${said.slice(0, room)}\n[${(said.length - room).toLocaleString()} more letters were left out]` : said;
}

/** How many letters of one tool's result are sent: about a quarter of what the model can take. */
export const roomFor = (size: number | null) => (size ? Math.max(2000, size) : 24000);

/** What a tool was given, with the long parts cut out of what is no longer sent. */
function givenTo(call: Call): string {
  if (!sound(call.args)) return "{}";
  if (!call.dropped || call.args.length < 1500) return call.args || "{}";
  const args = Object.entries(JSON.parse(call.args)).map(([name, value]) => [name, typeof value === "string" && value.length > 400 ? `${value.slice(0, 200)}\n[the rest is left out here to save room]` : value]);
  return JSON.stringify(Object.fromEntries(args));
}

/** About how many tokens a chat takes. A picture counts for a set amount. */
export const takes = (chat: Chat, size: number | null) => JSON.stringify(asSent(chat, size, "steps")).replace(/data:[^"]+/g, "x".repeat(2800)).length / 3.4;

/**
 * A chat with the oldest of what its tools said left out, once the model's memory is nearly full.
 * Then a good part at once, since each time the model has to read everything again.
 */
export function lighter(chat: Chat, size: number | null, besides = 0): Chat {
  if (!size || takes(chat, size) + besides < size * 0.72) return chat;
  let next = chat;
  const all = chat.messages.flatMap((m, at) => (m.steps ?? []).flatMap((s) => s.calls.map((c) => ({ at, c })))).filter(({ c }) => !c.dropped && ((c.result?.length ?? 0) > 300 || c.args.length > 1500));
  // The newest few are what it is working from.
  const old = all.slice(0, -3).map(({ c }) => c.id);
  while (old.length && takes(next, size) + besides > size * 0.45) {
    const now = new Set(old.splice(0, Math.max(1, Math.ceil(old.length / 6))));
    next = { ...next, messages: next.messages.map((m) => (m.steps ? { ...m, steps: m.steps.map((s) => ({ ...s, calls: s.calls.map((c) => (now.has(c.id) ? { ...c, dropped: true } : c)) })) } : m)) };
  }
  return next;
}

/** Goes before what you said in the middle of a job, or a small model may drop the job for it. */
const ADDED = "(The user says this while you are at work. Take it into account and carry on with the job, unless it tells you to do something else.)";

type Part = { type: string; [more: string]: unknown };
/** A message of yours as a model is sent it. */
function yours(m: Message): string | Part[] {
  const media: Part[] = [
    ...(m.files ?? []).filter((f) => f.kind !== "text").map((f) => (f.kind === "image" ? { type: "image_url", image_url: { url: f.data } } : { type: "input_audio", input_audio: { data: f.data.split(",")[1], format: "wav" } })),
    ...(m.images ?? []).map((url) => ({ type: "image_url", image_url: { url } })),
  ];
  return media.length ? [{ type: "text", text: wording(m) }, ...media] : wording(m);
}

/**
 * What it thought that a model is sent back: what it thought between tools, as the engine here wants it,
 * or with every reply, as some services insist on. Others refuse a request with any of it.
 */
export type Thoughts = "none" | "steps" | "all";

/** A chat as a model is sent it. */
export function asSent(chat: Chat, size: number | null = null, thoughts: Thoughts = "none"): unknown[] {
  const system = standing(chat);
  const out: { role: string; content: string | Part[]; [more: string]: unknown }[] = system ? [{ role: "system", content: system }] : [];
  // Many models take no two messages of yours in a row, as after a reply stopped before its first word.
  const say = (content: string | Part[]) => {
    const last = out.at(-1);
    if (last?.role !== "user") return out.push({ role: "user", content });
    const parts = (c: string | Part[]) => (typeof c === "string" ? [{ type: "text", text: c }] : c);
    last.content = typeof last.content === "string" && typeof content === "string" ? `${last.content}\n\n${content}` : [...parts(last.content), ...parts(content)];
  };
  for (const m of chat.messages.slice(chat.condensed?.upTo ?? 0)) {
    for (const step of m.steps ?? []) {
      out.push({
        role: "assistant",
        content: step.text,
        ...(thoughts === "all" || (thoughts === "steps" && step.thinking) ? { reasoning_content: step.thinking ?? "" } : {}),
        tool_calls: step.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: givenTo(c) } })),
      });
      for (const c of step.calls) out.push({ role: "tool", tool_call_id: c.id, content: resultFor(c, roomFor(size)) });
      // Few models take pictures from a tool itself, but any that sees takes them from you.
      const pictures = step.calls.filter((c) => !c.dropped).flatMap((c) => c.images ?? []);
      if (pictures.length) say([{ type: "text", text: "(What the tool gave back as a picture.)" }, ...pictures.map((url) => ({ type: "image_url", image_url: { url } }))]);
      for (const added of step.said ?? []) say(yours({ ...added, text: `${ADDED}\n\n${added.text}` }));
    }
    if (m.role === "user") say(yours(m));
    else if (m.text) out.push({ role: m.role, content: m.text, ...(thoughts === "all" ? { reasoning_content: m.thinking ?? "" } : {}) });
  }
  return out;
}

/** Whether a tool can be given this: JSON, and an object. */
export function sound(args: string): boolean {
  try {
    const value = JSON.parse(args || "{}");
    return !!value && typeof value === "object" && !Array.isArray(value);
  } catch {
    return false;
  }
}

/** A tool the model wants used. */
export interface Wish {
  id: string;
  name: string;
  args: string;
}

/** The controls places elsewhere know too. The rest are llama.cpp's own. */
const COMMON = ["top_p", "seed", "presence_penalty", "frequency_penalty"];

/** The shape asked for, in the way the request says it. Throws when it cannot be read. */
export function shape(format: Format | null, local: boolean): Record<string, unknown> {
  if (!format) return {};
  if (format.kind === "json") return { response_format: { type: "json_object" } };
  if (!format.text.trim()) return {};
  if (format.kind === "grammar") return local ? { grammar: format.text } : {};
  let schema: unknown;
  try {
    schema = JSON.parse(format.text);
  } catch {
    throw new Error("The shape set for replies in Chat settings is not proper JSON, so it cannot be used.");
  }
  return { response_format: { type: "json_schema", json_schema: { name: "reply", strict: true, schema } } };
}

/** Places that turned out to want all that was thought sent back. */
const wantThoughts = new Set<string>();

/** Sends a chat to a model and tells `on` how the reply stands each time more of it arrives. Gives back the tools it wants used, if any. */
export async function ask(
  chat: Chat,
  model: Model,
  signal: AbortSignal,
  on: (reply: Partial<Take>) => void,
  {
    named,
    tools = [],
    size = null,
    cut,
  }: {
    named?: (id: string) => void;
    tools?: Offered[];
    size?: number | null;
    /** It had to stop before it was done: at the model's memory, or at a limit on how long a reply may be. */
    cut?: (at: "memory" | "limit") => void;
  } = {},
): Promise<Wish[]> {
  const post = (thoughts: Thoughts) => reach("/chat", {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat: chat.id,
      place: model.place,
      model: model.id,
      messages: asSent(chat, size, thoughts),
      ...(tools.length ? { tools: asOffered(tools) } : {}),
      // The shape holds for its thinking too, which would then be all it says.
      effort: chat.format ? "off" : chat.effort,
      ...(chat.temperature === null ? {} : { temperature: chat.temperature }),
      ...(chat.maxTokens === null ? {} : { max_tokens: chat.maxTokens }),
      ...Object.fromEntries(Object.entries(chat.sampling).filter(([name, value]) => value !== null && (model.place === HERE || COMMON.includes(name)))),
      ...(chat.stop.length ? { stop: chat.stop } : {}),
      ...shape(chat.format, model.place === HERE),
    }),
  });
  const why = async (): Promise<string> => (await answer.json().catch(() => ({}))).error ?? "The model did not answer.";
  let answer = await post(model.place === HERE ? "steps" : wantThoughts.has(model.place) ? "all" : "none");
  if (!answer.ok && model.place !== HERE) {
    const said = await why();
    if (!said.includes("reasoning_content")) throw new Error(said);
    // It wants what was thought sent back, or will not have it: the other way, then.
    const wants = !wantThoughts.delete(model.place);
    if (wants) wantThoughts.add(model.place);
    answer = await post(wants ? "all" : "none");
  }
  if (!answer.ok || !answer.body) throw new Error(await why());
  // Said once, for what was just given, and not again with every reply after it.
  const given = chat.messages.slice(-2).some((m) => m.images?.length || m.files?.some((f) => f.kind !== "text") || m.steps?.some((s) => s.calls.some((c) => c.images?.length) || s.said?.some((a) => a.files?.some((f) => f.kind !== "text"))));
  if (given && answer.headers.get("x-pictures-left-out")) on({ note: "This model cannot take pictures or sound, so it was sent the words only." });

  const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  let text = "";
  let thought = "";
  let pieces = 0;
  let began = 0;
  let finished = false;
  let short = false;
  let whole = 0;
  let id = "";
  const wishes: Wish[] = [];
  for (;;) {
    const { done, value } = await reader.read().catch((why) => {
      if (signal.aborted) throw why;
      // The line went dead: told below, in better words than the browser's.
      return { done: true, value: undefined };
    });
    if (done || value === undefined) break;
    const lines = (rest + value).split(/\r?\n/);
    rest = lines.pop() ?? "";
    let fresh = false;
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        finished = true;
        continue;
      }
      const part = JSON.parse(data);
      if (part.error) throw new Error(part.error.message ?? "The model stopped with an error.");
      if (part.id && !id) named?.((id = part.id));
      const read = part.prompt_progress;
      if (read && !began && read.total > read.cache) on({ reading: Math.floor((100 * (read.processed - read.cache)) / (read.total - read.cache)) });
      const choice = part.choices?.[0];
      const delta = choice?.delta ?? {};
      const more = delta.reasoning_content ?? delta.reasoning ?? "";
      if (more || delta.content) {
        began ||= performance.now();
        pieces++;
        thought += more;
        text += delta.content ?? "";
        fresh = true;
      }
      // Written in pieces too, each saying which one it belongs to.
      for (const piece of delta.tool_calls ?? []) {
        const wish = (wishes[piece.index ?? 0] ??= { id: "", name: "", args: "" });
        began ||= performance.now();
        pieces++;
        wish.id ||= piece.id ?? "";
        wish.name += piece.function?.name ?? "";
        wish.args += piece.function?.arguments ?? "";
      }
      if (choice?.finish_reason) finished = true;
      if (choice?.finish_reason === "length") short = true;
      if (part.usage || part.timings) {
        const tokens = part.usage?.completion_tokens ?? part.timings?.predicted_n ?? pieces;
        const seconds = (performance.now() - began) / 1000;
        whole = part.usage?.total_tokens ?? whole;
        on({ stats: { tokens, perSecond: part.timings?.predicted_per_second ?? (seconds > 0 ? tokens / seconds : 0), context: part.usage?.total_tokens } });
      }
    }
    if (fresh) {
      const { thinking, answer } = apart(text);
      const seconds = (performance.now() - began) / 1000;
      // Until the engine gives its own count, a piece is close to a token.
      on({ reading: undefined, text: answer, thinking: thought + thinking, ...(finished ? {} : { stats: { tokens: pieces, perSecond: seconds > 0.3 ? pieces / seconds : 0 } }) });
    }
  }
  on({ reading: undefined });
  if (!finished) throw new Error("The model stopped in the middle of its reply.");
  if (short) cut?.(size && whole >= size * 0.97 ? "memory" : "limit");
  return wishes.filter((w) => w?.name).map((w) => ({ ...w, id: w.id || callId() }));
}

/** Nine letters and numbers: some models take no other kind. */
export const callId = () => Array.from({ length: 9 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("");
