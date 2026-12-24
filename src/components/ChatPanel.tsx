import { useEffect } from "react";
import type { Chat, Sampling } from "../lib/api";
import { Field, whole } from "./Fields";

const FINE: { id: keyof Sampling; name: string; about: string; hint: string; whole?: boolean }[] = [
  { id: "top_p", name: "Top P", about: "Picks only from the likeliest words that add up to this share.", hint: "0.95" },
  { id: "top_k", name: "Top K", about: "Picks only from this many of the likeliest words.", hint: "40", whole: true },
  { id: "min_p", name: "Min P", about: "Leaves out words this much less likely than the best one.", hint: "0.05" },
  { id: "repeat_penalty", name: "Repeat penalty", about: "Above 1 makes it repeat itself less.", hint: "1.0" },
  { id: "seed", name: "Seed", about: "The same number gives the same reply again.", hint: "random", whole: true },
];

/** What this one chat is told and how it is answered. */
export function ChatPanel({ chat, local, onChange, onClose }: { chat: Chat; local: boolean; onChange: (change: Partial<Chat>) => void; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const number = (text: string) => (text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : null);
  return (
    <aside className="side-panel" role="dialog" aria-label="Chat settings">
      <header>
        <div>
          <h2>Chat settings</h2>
          <p>For this chat only. What new chats start with is in Settings.</p>
        </div>
        <button className="icon" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>
      <div className="side-body">
        <section>
          <h3>Instructions</h3>
          <textarea rows={7} value={chat.system} onChange={(e) => onChange({ system: e.target.value })} placeholder="Who the model should be, and how it should answer" />
        </section>
        <section>
          <h3>Temperature</h3>
          <div className="slide">
            <input type="range" min={0} max={2} step={0.05} value={chat.temperature ?? 0.8} onChange={(e) => onChange({ temperature: Number(e.target.value) })} aria-label="Temperature" />
            <b>{chat.temperature === null ? "auto" : chat.temperature.toFixed(2)}</b>
            {chat.temperature !== null && <button onClick={() => onChange({ temperature: null })}>Auto</button>}
          </div>
          <em>Low is steady and predictable, high is more surprising.</em>
        </section>
        <section>
          <h3>Longest reply</h3>
          <Field value={chat.maxTokens?.toString() ?? ""} placeholder="No limit" onSave={(v) => onChange({ maxTokens: whole(v) || null })} aria-label="Longest reply in tokens" />
          <em>In tokens, thinking included. A token is about three quarters of a word.</em>
        </section>
        <details>
          <summary>Finer controls</summary>
          {FINE.filter((f) => local || f.id === "top_p" || f.id === "seed").map((f) => (
            <label key={f.id}>
              <span>{f.name}</span>
              <Field
                value={chat.sampling[f.id]?.toString() ?? ""}
                placeholder={f.hint}
                onSave={(v) => {
                  const n = f.whole ? whole(v) : number(v);
                  onChange({ sampling: { ...chat.sampling, [f.id]: n } });
                }}
              />
              <em>{f.about}</em>
            </label>
          ))}
        </details>
      </div>
    </aside>
  );
}
