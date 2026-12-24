// The window's line to its own local endpoint (src-tauri/src/server.rs).

import { asOffered, type Offered } from "./tools";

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
}

export interface EngineStatus {
  stage: "idle" | "loading" | "ready" | "failed";
  model: string | null;
  problem: string | null;
  /** What the engine says about the model, once it is loaded. */
  info: Info | null;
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

export interface Overview {
  engine: EngineStatus;
  /** Where the engine is, or null when there is none. */
  installed: string | null;
  /** The folder everything is kept in. */
  home: string;
  /** Goes up whenever something about a tool server changes. */
  tools: number;
  /** The Kyanite app is open on this PC. */
  kyanite: boolean;
  speech: { installed: boolean; folder: string };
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
}

export interface Tuning {
  context: number | null;
  gpu_layers: number | null;
  small_memory: boolean;
  extra: string;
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
  /** Keeps the speech model loaded for as long as the app is open. */
  speech_keep: boolean;
  /** Shows the chats in the Kyanite app while that is open. */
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
}

/** The finer controls over how words are picked. null leaves it to the model. */
export interface Sampling {
  top_p: number | null;
  top_k: number | null;
  min_p: number | null;
  repeat_penalty: number | null;
  seed: number | null;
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
}

/** What a model wrote before it turned to tools, and the tools. */
export interface Step {
  text: string;
  thinking?: string;
  calls: Call[];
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
  /** What the Kyanite app had to say to the model along with your words. */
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
  messages: Message[];
  system: string;
  temperature: number | null;
  maxTokens: number | null;
  /** "auto", "off" or how hard to think. */
  effort: string;
  sampling: Sampling;
  /** The tool servers this chat has on, by id. */
  tools: string[];
  /** What was said before message `upTo` is sent as this summary, to make room. Nothing is deleted. */
  condensed?: { upTo: number; summary: string };
}

export interface ChatLine {
  id: string;
  title: string;
  updated: number;
  pinned: boolean;
}

export interface Count {
  exact: boolean;
  total?: number | null;
  parts?: Record<string, number>;
}

async function call<T>(path: string, body?: unknown, method = body === undefined ? "GET" : "POST", signal?: AbortSignal): Promise<T> {
  const answer = await fetch(URL + path, {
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
    const answer = await fetch(`${URL}/speech/${recording}${end ? "?end" : ""}`, { method: "POST", body: sound });
    const said = await answer.json().catch(() => ({}));
    if (!answer.ok) throw new Error(said.error ?? "What you said could not be turned into text.");
    return said.text;
  },
  /** Passes on what happens in a chat to the Kyanite app, if that is open. `context`: what it wants the model to know. */
  tellKyanite: (event: Record<string, unknown>) => call<{ context: string | null }>("/kyanite", event),
  overview: () => call<Overview>("/state"),
  models: () => call<{ models: Model[]; offline: string[] }>("/models"),
  modelsHere: () => call<{ models: Model[]; offline: string[] }>("/models/here"),
  log: () => call<string[]>("/log"),
  settings: () => call<Settings>("/settings"),
  saveSettings: (settings: Settings) => call<Settings>("/settings", settings),
  pick: () => call<{ path: string | null }>("/pick", {}),
  load: (model: string) => call("/load", { model }),
  unload: () => call("/unload", {}),
  chats: (find = "") => call<ChatLine[]>(`/chats?find=${encodeURIComponent(find)}`),
  count: (model: string, messages: unknown[], tools: Offered[], texts: Record<string, string>) => call<Count>("/count", { model, messages, tools: asOffered(tools), texts }),
  tools: () => call<Record<string, ServerState>>("/tools"),
  /** Starts these servers if need be, and waits up to so many seconds for them. */
  toolsReady: (ids: string[], wait = 0) => call<Record<string, ServerState>>("/tools/ready", { ids, wait }),
  restartTools: (id: string) => call("/tools/restart", { id }),
  callTool: (server: string, tool: string, args: unknown, signal: AbortSignal) => call<{ text: string; images: string[]; failed: boolean }>("/tools/call", { server, tool, args }, "POST", signal),
  answerNow: (id: string) => call<{ done: boolean }>("/answer-now", { id }),
  export: (name: string, text: string) => call<{ saved: boolean }>("/export", { name, text }),
  openFolder: () => call("/open-folder", {}),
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
  const told = message.kyanite && `<from_kyanite>\n${message.kyanite}\n</from_kyanite>`;
  return [...files, message.text, told].filter(Boolean).join("\n\n");
}

export const standing = (chat: Chat) =>
  [chat.system.trim(), chat.condensed && `Summary of the conversation before this point:\n${chat.condensed.summary}`].filter(Boolean).join("\n\n");

/** What a tool said, cut down to what the model has room for. All of it stays in the chat. */
export function resultFor(call: Call, room: number): string {
  if (call.state === "refused") return "The user did not allow this. Do not try it again. Carry on without it, or ask them.";
  if (call.result === undefined) return "This was stopped before it was done.";
  const said = call.result || (call.images?.length ? "Done. The picture follows." : "Done. It said nothing.");
  return said.length > room ? `${said.slice(0, room)}\n[${(said.length - room).toLocaleString()} more letters were left out]` : said;
}

/** How many letters of one tool's result are sent: about a quarter of what the model can take. */
export const roomFor = (size: number | null) => (size ? Math.max(2000, size) : 24000);

/** A chat as a model is sent it. `local`: to the engine here, which wants to see what was thought between tools. */
export function asSent(chat: Chat, size: number | null = null, local = false): unknown[] {
  const system = standing(chat);
  const out: unknown[] = system ? [{ role: "system", content: system }] : [];
  for (const m of chat.messages.slice(chat.condensed?.upTo ?? 0)) {
    for (const step of m.steps ?? []) {
      out.push({
        role: "assistant",
        content: step.text,
        ...(local && step.thinking ? { reasoning_content: step.thinking } : {}),
        tool_calls: step.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: sound(c.args) ? c.args || "{}" : "{}" } })),
      });
      for (const c of step.calls) out.push({ role: "tool", tool_call_id: c.id, content: resultFor(c, roomFor(size)) });
      // Few models take pictures from a tool itself, but any that sees takes them from you.
      const pictures = step.calls.flatMap((c) => c.images ?? []);
      if (pictures.length) out.push({ role: "user", content: [{ type: "text", text: "(What the tool gave back as a picture.)" }, ...pictures.map((url) => ({ type: "image_url", image_url: { url } }))] });
    }
    if (m.role === "assistant" && !m.text) continue;
    const media = [
      ...(m.files ?? []).filter((f) => f.kind !== "text").map((f) => (f.kind === "image" ? { type: "image_url", image_url: { url: f.data } } : { type: "input_audio", input_audio: { data: f.data.split(",")[1], format: "wav" } })),
      ...(m.images ?? []).map((url) => ({ type: "image_url", image_url: { url } })),
    ];
    out.push({ role: m.role, content: media.length ? [{ type: "text", text: wording(m) }, ...media] : wording(m) });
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

/** Sends a chat to a model and tells `on` how the reply stands each time more of it arrives. Gives back the tools it wants used, if any. */
export async function ask(
  chat: Chat,
  model: Model,
  signal: AbortSignal,
  on: (reply: Partial<Take>) => void,
  { named, tools = [], size = null }: { named?: (id: string) => void; tools?: Offered[]; size?: number | null } = {},
): Promise<Wish[]> {
  const answer = await fetch(`${URL}/chat`, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      place: model.place,
      model: model.id,
      messages: asSent(chat, size, model.place === HERE),
      ...(tools.length ? { tools: asOffered(tools) } : {}),
      effort: chat.effort,
      ...(chat.temperature === null ? {} : { temperature: chat.temperature }),
      ...(chat.maxTokens === null ? {} : { max_tokens: chat.maxTokens }),
      ...Object.fromEntries(Object.entries(chat.sampling).filter(([name, value]) => value !== null && (model.place === HERE || ["top_p", "seed"].includes(name)))),
    }),
  });
  if (!answer.ok || !answer.body) throw new Error((await answer.json().catch(() => ({}))).error ?? "The model did not answer.");
  // Said once, for what was just given, and not again with every reply after it.
  const given = chat.messages.slice(-2).some((m) => m.images?.length || m.files?.some((f) => f.kind !== "text") || m.steps?.some((s) => s.calls.some((c) => c.images?.length)));
  if (given && answer.headers.get("x-pictures-left-out")) on({ note: "This model cannot take pictures or sound, so it was sent the words only." });

  const reader = answer.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  let text = "";
  let thought = "";
  let pieces = 0;
  let began = 0;
  let finished = false;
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
      if (choice?.finish_reason === "length") on({ note: "It ran out of room: the reply limit or the model's memory was reached." });
      if (part.usage || part.timings) {
        const tokens = part.usage?.completion_tokens ?? part.timings?.predicted_n ?? pieces;
        const seconds = (performance.now() - began) / 1000;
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
  return wishes.filter((w) => w?.name).map((w) => ({ ...w, id: w.id || `call-${Math.random().toString(36).slice(2, 11)}` }));
}
