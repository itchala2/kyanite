import type { Call, Chat, Server, ServerState, Skill, Tool } from "./api";
import { skillTools, WORK, WORK_TOOLS } from "./work";

// Tools as a model is offered them, and servers as people paste them.

/** A tool as this model knows it: by a name no other tool in the chat has. */
export interface Offered {
  name: string;
  server: Server;
  tool: Tool;
}

const plain = (text: string) => text.replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");

export type Rule = "allow" | "ask" | "off";
/** What was chosen for a tool. Until then, one that says it only reads may be used, and any other asks first. */
export const ruleFor = (server: Server, tool: Tool): Rule => (server.rules[tool.name] as Rule) ?? (tool.reads ? "allow" : "ask");

/** The separate app Kyanite Prism's own tools, which come and go with it. Kept in step with `is_it` in prism.rs. */
export const isPrism = (server: Server) => /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):47600(\/|$)/.test(server.url);

/** The tools a chat has on. `skills`: those a model may turn to by itself. */
export function offered(chat: Chat, servers: Server[], states: Record<string, ServerState>, skills: Skill[]): Offered[] {
  // A model held to a shape cannot ask for a tool.
  if (chat.format) return [];
  const own = [...(chat.work ? WORK_TOOLS.map((tool) => ({ server: WORK, tool })) : []), ...skillTools(chat, skills)];
  const all = [...own, ...servers.filter((s) => chat.tools.includes(s.id)).flatMap((server) => (states[server.id]?.tools ?? []).filter((tool) => ruleFor(server, tool) !== "off").map((tool) => ({ server, tool })))];
  const taken = new Set<string>();
  return all.map(({ server, tool }) => {
    // Its own name where that will do: a small model gets short names right more often.
    const own = plain(tool.name);
    const shared = all.some((other) => other.tool !== tool && plain(other.tool.name) === own);
    const wanted = (shared ? `${plain(server.name)}_${own}` : own).slice(0, 60) || "tool";
    let name = wanted;
    for (let n = 2; taken.has(name); n++) name = `${wanted}_${n}`;
    taken.add(name);
    return { name, server, tool };
  });
}

export const asOffered = (tools: Offered[]) => tools.map(({ name, tool }) => ({ type: "function", function: { name, description: tool.about ?? tool.title ?? "", parameters: tool.schema } }));

/** The most telling thing a tool was given, for the one line it gets in the chat. */
export function gist(call: Call): string {
  try {
    const args = JSON.parse(call.args || "{}");
    const first = Object.values(args).find((v) => typeof v === "string" || typeof v === "number");
    return first === undefined ? "" : String(first).split("\n")[0].slice(0, 90);
  } catch {
    return "";
  }
}

/** Splits a command as typed, keeping what is in double quotes together. Backslashes are left alone: they are in every Windows path. */
export const words = (line: string) => [...line.matchAll(/(?:"[^"]*"|[^\s"])+/g)].map(([word]) => word.replace(/"/g, ""));
export const line = (command: string, args: string[]) => [command, ...args].map((word) => (/\s/.test(word) || !word ? `"${word}"` : word)).join(" ").trim();

/** `NAME=value` or `Name: value`, one on each line. */
export function pairs(text: string, mark: "=" | ":"): Record<string, string> {
  const found = text.split("\n").map((l) => [l, l.indexOf(mark)] as const).filter(([, at]) => at > 0);
  return Object.fromEntries(found.map(([l, at]) => [l.slice(0, at).trim(), l.slice(at + 1).trim()]));
}
export const unpaired = (map: Record<string, string>, mark: "=" | ":") => Object.entries(map).map(([k, v]) => `${k}${mark}${mark === ":" ? " " : ""}${v}`).join("\n");

const fresh = () => `t-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const server = (part: Partial<Server>): Server => ({ id: fresh(), name: "", command: "", args: [], env: {}, url: "", headers: {}, on: true, rules: {}, ...part });
const strings = (of: unknown): Record<string, string> => (of && typeof of === "object" ? Object.fromEntries(Object.entries(of).map(([k, v]) => [k, String(v)])) : {});

/** A name out of a command or an address, when none was given. */
function called(server: Server): string {
  const { command, args, url } = server;
  if (isPrism(server)) return "Kyanite Prism";
  if (url) return new URL(url).hostname.replace(/^(www|mcp|api)\./, "");
  const main = args.find((a) => !a.startsWith("-")) ?? command;
  const last = main.replace(/@[\d.^~a-z-]*$/i, (tag, at) => (at > 0 ? "" : tag)).split(/[\\/]/).filter(Boolean).pop() ?? command;
  return last.replace(/\.(exe|cmd|js|mjs|py)$/i, "").replace(/^(mcp-server-|server-)|(-mcp(-server)?|-server)$/g, "") || command;
}

/**
 * Servers out of whatever was pasted: the setup text servers give for other apps (JSON, whole or a piece of it),
 * a web address, or a command. Throws with what was wrong.
 */
export function pasted(text: string): Server[] {
  const said = text.trim().replace(/^```\w*\n?|```$/g, "").trim();
  if (!said) throw new Error("There is nothing there yet.");
  if (/^https?:\/\/\S+$/.test(said)) return [server({ url: said })].map((s) => ({ ...s, name: called(s) }));
  if (!/^["{]\s*["\n}]?/.test(said) || !said.includes("{")) {
    const [command, ...args] = words(said.replace(/\s*\n\s*/g, " "));
    const found = server({ command, args });
    return [{ ...found, name: called(found) }];
  }
  let json: Record<string, unknown> | undefined;
  // A piece copied out of a bigger file is often missing its outer brackets, or has a comma left at the end.
  for (const attempt of [said, said.replace(/,\s*$/, ""), `{${said.replace(/,\s*$/, "")}}`]) {
    try {
      json ??= JSON.parse(attempt);
    } catch {}
  }
  if (!json || typeof json !== "object") throw new Error("That looks like a setup text, but a bracket or a comma in it is out of place.");
  const inside = (json.mcpServers ?? json.servers ?? (json.mcp as Record<string, unknown>)?.servers ?? json) as Record<string, Record<string, unknown>>;
  const list = typeof (inside.command ?? inside.url) === "string" ? { "": inside as Record<string, unknown> } : inside;
  const found = Object.entries(list)
    .filter(([, s]) => s && typeof s === "object" && (s.command || s.url || s.serverUrl || s.httpUrl))
    .map(([name, s]) => {
      const one = server({ name, command: String(s.command ?? ""), args: Array.isArray(s.args) ? s.args.map(String) : [], env: strings(s.env), url: s.command ? "" : String(s.url ?? s.serverUrl ?? s.httpUrl), headers: strings(s.headers) });
      return { ...one, name: name || called(one) };
    });
  if (!found.length) throw new Error("There is no server in that text. It should have a command or a url in it.");
  return found;
}
