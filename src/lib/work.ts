import { api, type Chat, type Given, type Mode, type Server, type Skill, type Tool, type Work } from "./api";
import type { Offered } from "./tools";

// The tools Kyanite has of its own: working in a folder, and skills.
// Working in a folder is done by src-tauri/src/work.rs. Whether it may is decided here.

const own = (id: string): Server => ({ id, name: "Kyanite", command: "", args: [], env: {}, url: "", headers: {}, on: true, rules: {} });
export const WORK = own("own:work");
export const SKILLS = own("own:skills");

const text = (description: string) => ({ type: "string", description });
const tool = (name: string, about: string, given: Record<string, unknown>, required: string[], reads = false): Tool => ({ name, title: null, about, reads, schema: { type: "object", properties: given, required } });

const PATH = "Path from the folder you work in, like src/main.py";
export const WORK_TOOLS: Tool[] = [
  tool("list_files", "Lists the files and folders in a folder.", { path: text("Folder to look in. Leave out for the whole project."), depth: { type: "integer", description: "How many levels deep. 2 if left out." } }, [], true),
  tool("read_file", "Reads a file, or part of a long one. Can also show you a picture.", { path: text(PATH), from: { type: "integer", description: "First line to read" }, lines: { type: "integer", description: "How many lines" } }, ["path"], true),
  tool("search_files", "Finds lines in the project's files that have some text.", { text: text("What to look for. May be a regular expression."), path: text("Folder or file to look in. Leave out for the whole project."), ending: text("Only files that end like this, for example .py") }, ["text"], true),
  tool("edit_file", "Replaces one piece of a file with another. Read the file first. The best way to change a file that exists.", { path: text(PATH), old: text("The exact text to replace, copied from the file, with enough lines around it to be in the file only once"), new: text("What to put there instead"), all: { type: "boolean", description: "Replace every place it is found" } }, ["path", "old", "new"]),
  tool("write_file", "Makes a new file, or replaces all of an existing one.", { path: text(PATH), text: text("The whole contents of the file") }, ["path", "text"]),
  tool("move_file", "Moves or renames a file.", { from: text(PATH), to: text("Its new path") }, ["from", "to"]),
  tool("delete_file", "Deletes a file.", { path: text(PATH) }, ["path"]),
  tool("run_command", "Runs a command in the folder and gives back what it printed. It cannot be typed into while it runs. Everything it started ends with it, unless background is true.", { command: text("The command"), seconds: { type: "integer", description: "How long it may take" }, background: { type: "boolean", description: "True for something that keeps running, like a server or an app with a window" } }, ["command"]),
  tool("command_output", "Shows what a command left running in the background has printed.", { id: text("Its id, like command-1"), wait: { type: "integer", description: "Seconds to wait first" } }, ["id"], true),
  tool("stop_command", "Ends a command left running in the background.", { id: text("Its id, like command-1") }, ["id"], true),
];
const CHANGES = ["edit_file", "write_file", "move_file", "delete_file"];
export const changesFiles = (name: string) => CHANGES.includes(name);

export const MODES: { id: Mode; name: string; about: string }[] = [
  { id: "ask", name: "Ask first", about: "Reads freely. Asks before it changes a file or runs a command." },
  { id: "edits", name: "Change files freely", about: "Asks before it runs a command, or changes a file that can start programs by itself, like those in .git." },
  { id: "all", name: "Do everything", about: "Never asks, also not before a command." },
];

/** How a file that may always be changed is remembered, among the commands that may be run. No command starts like this. */
export const fileKey = (args: Record<string, unknown>) => `\n${JSON.stringify([args.path ?? args.from, args.to])}`;

/** Whether one of our own tools has to be asked about first. */
export async function mustAsk(work: Work | null, name: string, args: Record<string, unknown>): Promise<"touchy" | boolean> {
  if (!work || work.mode === "all") return false;
  if (changesFiles(name)) {
    if (!work.allowed.includes(fileKey(args)) && (await api.touchy(work.folder, args))) return "touchy";
    return work.mode === "ask" && !work.allowed.includes(fileKey(args));
  }
  if (name === "run_command") return !work.allowed.includes(String(args.command ?? ""));
  return false;
}

const SYSTEMS: Record<string, string> = { windows: "Windows. Commands run in Windows PowerShell 5.1, where && does not work: put a ; between commands", macos: "macOS. Commands run in sh", linux: "Linux. Commands run in sh" };

/** What a model is told about the folder it works in. */
export function workWords(work: Work): string {
  const { notes, top } = work;
  return [
    `You are working on the user's computer, in the folder ${work.folder}. The system is ${SYSTEMS[work.system ?? ""] ?? work.system ?? "not known"}.`,
    "Do the work yourself with your tools. Do not tell the user to do it, and do not only show the code. Look at the files that matter before you change them, and change no more than is needed. When you have changed code, run or test it if you can, read what goes wrong, and fix it. If a tool fails, read why and try another way. When it is done, say in a few plain sentences what you did and whether you tried it out.",
    top?.length ? `In the folder: ${top.join(", ")}` : "The folder is empty.",
    notes && `The project's own notes for you, from ${notes.file}:\n${notes.text.length > 8000 ? `${notes.text.slice(0, 8000)}\n[There is more in ${notes.file}]` : notes.text}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** What is typed after the / for a skill. */
export const slug = (name: string) => name.trim().toLowerCase().replace(/\s+/g, "-");

/** What a skill needs that may be missing here, in a few words. */
export function doubt(skill: Skill, folder: boolean): string | null {
  if (skill.foreign) return "may not fully work here";
  if (skill.scripts && !folder) return "has scripts, which need a folder to work in";
  return null;
}

/** The tools that have to do with skills, for this chat. */
export function skillTools(chat: Chat, auto: Skill[]): { server: Server; tool: Tool }[] {
  const given = [...chat.skills, ...chat.messages.flatMap((m) => m.skills ?? [])];
  const free = auto.filter((s) => !s.by_hand && !chat.skills.some((g) => g.id === s.id));
  const tools: Tool[] = [];
  if (free.length)
    tools.push(tool("use_skill", `Gives you written instructions for a kind of job. Use one only when it fits what the user asks for. They are:\n${free.map((s) => `- ${slug(s.name)}: ${s.about.slice(0, 220)}`).join("\n")}`, { name: { type: "string", enum: free.map((s) => slug(s.name)) } }, ["name"], true));
  if (given.some((s) => s.files.length) || free.some((s) => s.files.length)) tools.push(tool("read_skill_file", "Reads a file that comes with a skill.", { skill: text("The skill's name"), file: text("The file, as the skill names it") }, ["skill", "file"], true));
  return tools.map((t) => ({ server: SKILLS, tool: t }));
}

/** The skill a model means, out of those it was given and those it may turn to. */
export function skillNamed(name: string, chat: Chat, auto: Skill[]): Given | Skill | undefined {
  const all: (Given | Skill)[] = [...chat.skills, ...chat.messages.flatMap((m) => m.skills ?? []), ...auto];
  return all.find((s) => slug(s.name) === slug(name));
}

/** What Kyanite Prism is told of a tool of ours: by the names it knows from other agents. */
export function forPrism({ server, tool }: Offered, args: Record<string, unknown>, folder: string): { tool_name: string; tool_input: Record<string, unknown> } | null {
  if (server.id !== WORK.id) return null;
  const at = (path: unknown) => (/^([a-z]:[\\/]|\/)/i.test(String(path)) ? String(path) : `${folder}/${path}`.replace(/\\/g, "/"));
  const file_path = at(args.path);
  switch (tool.name) {
    case "read_file": return { tool_name: "Read", tool_input: { file_path } };
    case "write_file": return { tool_name: "Write", tool_input: { file_path, content: args.text } };
    case "edit_file": return { tool_name: "Edit", tool_input: { file_path, old_string: args.old, new_string: args.new } };
    case "search_files": return { tool_name: "Grep", tool_input: { pattern: args.text } };
    case "list_files": return { tool_name: "Glob", tool_input: { pattern: args.path || "*" } };
    case "move_file": return { tool_name: "Bash", tool_input: { command: `Move ${args.from} to ${args.to}` } };
    case "delete_file": return { tool_name: "Bash", tool_input: { command: `Delete ${args.path}` } };
    case "run_command": return { tool_name: "Bash", tool_input: { command: args.command } };
    default: return { tool_name: "Bash", tool_input: { command: `${tool.name} ${args.id ?? ""}` } };
  }
}
