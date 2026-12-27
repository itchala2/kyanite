import type { Attachment, Call, Chat, Message, Preset, Sampling, Settings, Step, Take } from "./api";

// Making chats, and turning them into other things.

export const NO_SAMPLING: Sampling = {
  top_p: null,
  top_k: null,
  min_p: null,
  repeat_penalty: null,
  seed: null,
  repeat_last_n: null,
  presence_penalty: null,
  frequency_penalty: null,
  dry_multiplier: null,
  dry_allowed_length: null,
  dry_penalty_last_n: null,
  xtc_probability: null,
  xtc_threshold: null,
  typical_p: null,
};

export const blank = (settings?: Settings | null): Chat => {
  const defaults = settings?.defaults;
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: "New chat",
    created: Date.now(),
    updated: Date.now(),
    messages: [],
    system: defaults?.system ?? "",
    temperature: defaults?.temperature ?? null,
    maxTokens: defaults?.max_tokens ?? null,
    effort: defaults?.effort || "auto",
    sampling: NO_SAMPLING,
    tools: settings?.servers.filter((s) => s.on).map((s) => s.id) ?? [],
    stop: [],
    format: null,
    skills: [],
    work: null,
  };
};

/** A chat from disk, with whatever has been added to chats since it was saved. */
export function whole({ think, ...kept }: Chat & { think?: boolean }): Chat {
  return { ...blank(), ...(think === false ? { effort: "off" } : {}), ...kept, sampling: { ...NO_SAMPLING, ...kept.sampling } };
}

/** One reply out of a message. */
export const taken = ({ steps, text, thinking, model, stats, problem, note, stopped }: Take): Take => ({ steps, text, thinking, model, stats, problem, note, stopped });

/** The replies a message holds. One that came to nothing is not worth keeping. */
export const takesOf = (message: Message): Take[] => (message.takes ?? [taken(message)]).filter((t) => t.text || t.steps);

/** Changes one use of a tool, also in a reply that is not the one shown. */
export function alterCall(chat: Chat, id: string, change: Partial<Call>): Chat {
  const within = (steps?: Step[]) => steps?.map((s) => ({ ...s, calls: s.calls.map((c) => (c.id === id ? { ...c, ...change } : c)) }));
  return { ...chat, messages: chat.messages.map((m) => (m.steps || m.takes ? { ...m, steps: within(m.steps), ...(m.takes ? { takes: m.takes.map((t) => ({ ...t, steps: within(t.steps) })) } : {}) } : m)) };
}

/** The first words said, as a name for the chat. */
export const nameFor = (text: string, files: Attachment[]) => {
  const line = text.trim().split("\n")[0] || files[0]?.name || "New chat";
  return line.length > 46 ? `${line.slice(0, 46).trimEnd()}…` : line;
};

/** A new chat with the first `n` messages of another. */
export function copy(from: Chat, n: number): Chat {
  const { id, created, updated } = blank();
  // What was changed in files belongs to the chat it was done in, and is undone there.
  const messages = from.messages.slice(0, n).map((m) => (m.steps ? { ...m, steps: m.steps.map((s) => ({ ...s, calls: s.calls.map(({ files: _, ...c }) => c) })) } : m));
  return { ...from, id, created, updated, pinned: false, archived: false, unnamed: true, messages, condensed: from.condensed && from.condensed.upTo <= n ? from.condensed : undefined };
}

export const asMarkdown = (chat: Chat) =>
  [
    `# ${chat.title}`,
    ...chat.messages.map((m) => {
      const files = (m.files ?? []).map((f) => `*[${f.name}]*`).join(" ");
      const skills = (m.skills ?? []).map((s) => `*With the skill ${s.name}*`).join(" ");
      const used = (m.steps ?? []).map((s) => [s.text, ...s.calls.map((c) => `*Used ${c.tool || c.name}*`), ...(s.said ?? []).map((a) => `**You, meanwhile:** ${a.text}`)].filter(Boolean).join("\n\n"));
      return `**${m.role === "user" ? "You" : (m.model?.name ?? "Model")}**\n\n${[files, skills, ...used, m.text].filter(Boolean).join("\n\n")}`;
    }),
  ].join("\n\n---\n\n") + "\n";

export const presetOf = (chat: Chat, model: string | null, name: string): Preset => ({
  id: `s-${Date.now().toString(36)}`,
  name,
  model,
  system: chat.system,
  effort: chat.effort,
  temperature: chat.temperature,
  maxTokens: chat.maxTokens,
  sampling: chat.sampling,
  stop: chat.stop,
  format: chat.format,
  tools: chat.tools,
  skills: chat.skills.map((s) => s.id),
});

export const size = (bytes: number) => (bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : bytes < 1e12 ? `${(bytes / 1e9).toFixed(1)} GB` : `${(bytes / 1e12).toFixed(2)} TB`);
