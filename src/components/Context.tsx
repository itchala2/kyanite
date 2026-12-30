import { useEffect, useMemo, useRef, useState } from "react";
import { api, asSent, type Chat, type Count, resultFor, roomFor, skillWords, wording } from "../lib/api";
import { workWords } from "../lib/work";
import { asOffered, type Offered } from "../lib/tools";
import { Popover } from "./Popover";

const guess = (text: string) => Math.ceil(text.length / 3.8);
/** A picture or sound cannot be counted by its letters. */
const MEDIA = 800;

/** What the context is made of, as text to be counted. */
function split(chat: Chat, tools: Offered[], size: number | null) {
  const live = chat.messages.slice(chat.condensed?.upTo ?? 0);
  const files = live.flatMap((m) => m.files ?? []);
  const steps = live.flatMap((m) => m.steps ?? []);
  const texts: Record<string, string> = {
    tools: tools.length ? JSON.stringify(asOffered(tools)) : "",
    results: steps.flatMap((s) => s.calls.map((c) => resultFor(c, roomFor(size)))).join("\n"),
    system: chat.system,
    skills: [...chat.skills, ...live.flatMap((m) => m.skills ?? [])].map(skillWords).join("\n"),
    folder: chat.work ? workWords(chat.work) : "",
    summary: chat.condensed?.summary ?? "",
    you: live.filter((m) => m.role === "user").map((m) => m.text).join("\n"),
    replies: live.filter((m) => m.role === "assistant").flatMap((m) => [...(m.steps ?? []).flatMap((s) => [s.text, ...s.calls.map((c) => c.args)]), m.text]).filter(Boolean).join("\n"),
  };
  files.filter((f) => f.kind === "text").forEach((f, n) => (texts[`file ${n} ${f.name}`] = wording({ role: "user", text: "", files: [f] })));
  const media = files.filter((f) => f.kind !== "text").length + steps.reduce((sum, s) => sum + s.calls.reduce((n, c) => n + (c.images?.length ?? 0), 0), 0) + live.reduce((sum, m) => sum + (m.images?.length ?? 0), 0);
  return { texts: Object.fromEntries(Object.entries(texts).filter(([, text]) => text)), media };
}

/** How full the model's memory of this chat is, and what fills it. */
export function Context({
  chat,
  tools,
  model,
  ready,
  size,
  writing,
  condensing,
  onCondense,
}: {
  chat: Chat;
  /** The tools it is offered, which it reads about every time. */
  tools: Offered[];
  /** The model's id when it runs here. */
  model: string | null;
  ready: boolean;
  /** null: nobody has said. */
  size: number | null;
  /** Tokens written so far in a reply still on its way. */
  writing: number | null;
  condensing: boolean;
  onCondense: () => void;
}) {
  const [count, setCount] = useState<Count | null>(null);
  const still = writing === null;
  const { texts, media } = useMemo(() => split(chat, tools, size), [chat, tools, size]);
  const counted = useRef(chat.condensed);
  useEffect(() => {
    // Not while a reply is being written: it would be counted dozens of times over. Only when it was condensed meanwhile.
    if (!still && counted.current === chat.condensed) return;
    counted.current = chat.condensed;
    let gone = false;
    const timer = setTimeout(() => {
      if (!model || !ready || !(chat.messages.length || tools.length)) return setCount(null);
      api.count(model, asSent(chat, size, "steps"), tools, texts).then((said) => !gone && setCount(said.exact ? said : null), () => !gone && setCount(null));
    }, 250);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [chat, texts, tools, size, model, ready, still]);

  const parts = count?.parts ?? Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, guess(text)]));
  const sum = Object.values(parts).reduce((a, b) => a + b, 0);
  const total = (count?.total ?? sum + media * MEDIA) + (writing ?? 0);
  const rest = Math.max(0, total - sum - (writing ?? 0));
  const share = size ? Math.min(1, total / size) : 0;
  const files = Object.entries(parts).filter(([name]) => name.startsWith("file "));
  const rows = [
    { name: "Instructions", tokens: parts.system ?? 0, tone: 1 },
    { name: "Skills", tokens: parts.skills ?? 0, tone: 9 },
    { name: "About the folder", tokens: parts.folder ?? 0, tone: 10 },
    { name: "Summary of earlier", tokens: parts.summary ?? 0, tone: 2 },
    { name: "Files", tokens: files.reduce((a, [, n]) => a + n, 0), tone: 3 },
    { name: "Tools it can use", tokens: parts.tools ?? 0, tone: 7 },
    { name: "What tools said", tokens: parts.results ?? 0, tone: 8 },
    { name: "Your messages", tokens: parts.you ?? 0, tone: 4 },
    { name: "Replies", tokens: (parts.replies ?? 0) + (writing ?? 0), tone: 5 },
    { name: media ? "Pictures, sound and formatting" : "Formatting", tokens: rest, tone: 6 },
  ].filter((row) => row.tokens > 0);
  const live = chat.messages.length - (chat.condensed?.upTo ?? 0);
  return (
    <Popover
      name="Context"
      side="right"
      className="ring"
      label={
        <svg width="20" height="20" viewBox="0 0 20 20" className={share > 0.85 ? "is-full" : ""} aria-hidden="true">
          <circle cx="10" cy="10" r="7.5" />
          <circle cx="10" cy="10" r="7.5" pathLength={100} strokeDasharray={`${share * 100} 100`} transform="rotate(-90 10 10)" />
        </svg>
      }
    >
      {(close) => (
        <div className="context">
          <h3>Context</h3>
          <p className="context-sum">
            <b>{total.toLocaleString()}</b> {size ? `of ${size.toLocaleString()} tokens` : "tokens"}
            {size ? <span>{Math.round(share * 100)}%</span> : null}
          </p>
          {size && (
            <div className="context-bar">
              {rows.map((row) => (
                <i key={row.name} className={`tone-${row.tone}`} style={{ width: `${(row.tokens / Math.max(size, total)) * 100}%` }} />
              ))}
            </div>
          )}
          <ul>
            {rows.map((row) => (
              <li key={row.name}>
                <i className={`tone-${row.tone}`} />
                <span>{row.name}</span>
                <b>{row.tokens.toLocaleString()}</b>
              </li>
            ))}
            {size && (
              <li>
                <i />
                <span>Free</span>
                <b>{Math.max(0, size - total).toLocaleString()}</b>
              </li>
            )}
          </ul>
          {files.length > 0 && (
            <details>
              <summary>Each file</summary>
              <ul>
                {files
                  .sort((a, b) => b[1] - a[1])
                  .map(([name, tokens]) => (
                    <li key={name}>
                      <span>{name.replace(/^file \d+ /, "")}</span>
                      <b>{tokens.toLocaleString()}</b>
                    </li>
                  ))}
              </ul>
            </details>
          )}
          <p className="muted">{count ? "Counted by the model itself." : model ? "An estimate, until the model is loaded." : "An estimate: only models on this PC can be asked to count."}{size && total > size ? " This is more than it can take. Condense the chat, or give the model more memory in Settings." : ""}</p>
          <button
            className="button"
            disabled={condensing || !still || live < 4}
            onClick={() => {
              onCondense();
              close();
            }}
          >
            {condensing ? "Condensing" : "Condense the chat"}
          </button>
          <p className="muted">Has the model sum up what was said before the last exchange, and remember that in its place. You still see everything.</p>
        </div>
      )}
    </Popover>
  );
}
