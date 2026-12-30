import { api, ask, asSent, type Chat, type Condensed, HERE, type Message, type Model, takes, wording } from "./api";
import { asOffered, type Offered } from "./tools";

// A model can only read so much at once. Condensing has it sum up the older part of a chat, which is
// then sent in its place. Nothing is deleted: all of it stays on the screen.

/** Condensed by itself from here on: room is needed for the reply too, and for what is thought before it. */
const FULL = 0.78;

const SUM_UP =
  "Sum up our conversation so far, so that you could carry on from the summary alone. Keep every fact, decision, name, number and piece of code that may still matter, and what is still open. Write only the summary, in the language we have been speaking.";

/** Sent after a reply that was cut off, with room made since. Never shown. */
export const GO_ON =
  "Your last message was cut off there, because there was no more room for it. Carry on from exactly where it stops, as if there had been no break. Do not repeat any of it, do not start over, and do not mention this.";

const bare = (chat: Chat, messages: Message[]): Chat => ({ ...chat, system: "", skills: [], work: null, condensed: undefined, messages });
const from = (chat: Chat) => chat.condensed?.upTo ?? 0;

/** Whether a chat leaves too little room for a reply. */
export async function full(chat: Chat, model: Model, size: number, tools: Offered[]): Promise<boolean> {
  const guess = takes(chat, size) + (tools.length ? JSON.stringify(asOffered(tools)).length / 3.4 : 0);
  // Not near it by any measure, so nothing is asked.
  if (guess < size * 0.4) return false;
  const count = await api.count(model.id, asSent(chat, size, "steps"), tools, {}).catch(() => null);
  return (count?.exact && count.total ? count.total : guess) > size * FULL;
}

/**
 * Up to which message a chat is best condensed, with the last of yours in it still to be answered.
 * The exchange before that stays word for word when it is small. null: that would make no room worth having.
 */
export function upTo(chat: Chat, size: number): number | null {
  const yours = chat.messages.flatMap((m, n) => (m.role === "user" ? [n] : []));
  const [before = 0, now = 0] = yours.slice(-2);
  const worth = (end: number) => end > from(chat) && takes(bare(chat, chat.messages.slice(from(chat), end)), size) > size * 0.1;
  const small = takes(bare(chat, chat.messages.slice(before, now)), size) < size * 0.2;
  return small && worth(before) ? before : worth(now) ? now : null;
}

/**
 * Has the model sum up a chat up to message `end`. A chat longer than it can read at once is done in parts.
 * `reading` is told how much of it was read, in percent, and null while the summary is written.
 * `kept` gets each part as it is done.
 */
export async function condense(chat: Chat, end: number, model: Model, size: number | null, signal: AbortSignal, reading: (share: number | null) => void, kept: (now: Condensed) => void): Promise<void> {
  const here = model.place === HERE;
  const count = (messages: Message[], texts: Record<string, string> = {}) => (here ? api.count(model.id, asSent(bare(chat, messages), size, "steps"), [], texts).catch(() => null) : Promise.resolve(null));
  // Elsewhere a model may think whatever it is asked, and that counts too.
  const longest = size ? Math.round(Math.min(1500, Math.max(200, size * 0.12))) : 8000;
  let now = chat;
  const all = await count(chat.messages.slice(from(chat), end));
  // How far the guess is off for this chat: some languages and code take more than most.
  const off = all?.exact && all.total ? all.total / Math.max(1, takes(bare(chat, chat.messages.slice(from(chat), end)), size)) : 1.1;
  while (from(now) < end) {
    const start = from(now);
    const asked = (messages: Message[]): Chat => ({ ...now, messages: [...now.messages.slice(0, start), ...messages, { role: "user", text: SUM_UP }], effort: here ? "off" : "auto", maxTokens: longest, format: null, stop: [] });
    const fits = (messages: Message[]) => !size || takes(asked(messages), size) * off + longest < size * 0.96;
    const some = (to: number) => now.messages.slice(start, to);
    let to = end;
    while (!fits(some(to))) {
      const earlier = now.messages.findLastIndex((m, n) => n < to && n > start && m.role === "user");
      if (earlier < 0) break;
      to = earlier;
    }
    let part = some(to);
    if (!fits(part)) {
      // One exchange that is too long by itself: what there is room for, from its beginning and its end.
      const words = part.map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.role === "user" ? wording(m) : [...(m.steps ?? []).map((s) => s.text), m.text].filter(Boolean).join("\n")}`).join("\n\n");
      const cut = (letters: number): Message[] => [{ role: "user", text: words.length > letters ? `${words.slice(0, letters / 2)}\n[…]\n${words.slice(-letters / 2)}` : words }];
      let letters = Math.min(words.length, size! * 3);
      while (letters > 400 && !fits(cut(letters))) letters *= 0.85;
      part = cut(letters);
    }
    let summary = "";
    reading(0);
    await ask(asked(part), model, signal, (reply) => {
      if (reply.reading !== undefined) reading(Math.round(((start + (to - start) * (reply.reading / 100) - from(chat)) / (end - from(chat))) * 100));
      if (reply.text || reply.thinking) reading(null);
      summary = reply.text ?? summary;
    }, { size });
    summary = summary.trim();
    if (!summary) throw new Error("The model gave no summary, so nothing was changed.");
    const exact = await count(some(to), { summary });
    const tokens = Math.round(exact?.exact && exact.total ? exact.total : takes(bare(chat, some(to)), size) * off);
    const before = now.condensed ? now.condensed.tokens : 0;
    const done: Condensed = { upTo: to, summary, ...(before === undefined ? {} : { tokens: before + tokens }), takes: exact?.parts?.summary ?? Math.ceil(summary.length / 3.8) };
    now = { ...now, condensed: done };
    kept(done);
  }
}

/**
 * Puts what came after a break to what came before it. Many models say their last few words again, which are
 * left out. `done`: there is no more coming, so what may be the start of that is taken for what it is.
 */
export function joined(begun: string, more: string, done: boolean): string {
  const end = begun.slice(-400);
  const next = /[^\S\n]$/.test(begun) ? more.replace(/^[^\S\n]+/, "") : more;
  for (let n = 0; n < end.length; n++) {
    // From the start of a word only.
    if (n && /\S/.test(end[n - 1])) continue;
    const tail = end.slice(n);
    if (tail.trim().length < 6) break;
    if (next.startsWith(tail)) return begun + next.slice(tail.length);
    if (next.trimEnd() === tail.trimEnd() || (!done && tail.startsWith(next))) return begun;
  }
  return begun + next;
}
