import type { Condensed as Kept } from "../lib/api";
import { Markdown } from "../lib/markdown";
import { usePref } from "../lib/prefs";
import { ThinkingIcon } from "./ThinkingIcon";

/** While a chat is being condensed. The bar shows how much was read; how long the summary gets nobody knows. */
export function Condensing({ share, loading }: { share: number | null; loading: boolean }) {
  const [thinks] = usePref("thinking");
  const [shape] = usePref("thinkingShape");
  const [size] = usePref("thinkingSize");
  return (
    <div className={`condensing${thinks === "on" ? " has-icon" : ""}`} role="status">
      <p>
        {thinks === "on" && <ThinkingIcon shape={shape} size={Number(size)} />}
        <span>{loading ? "Loading the model" : "Condensing the chat"}</span>
      </p>
      <div className={`condensing-bar${share === null ? " is-writing" : ""}`}>
        <i style={{ width: `${share ?? 100}%` }} />
      </div>
    </div>
  );
}

/** Stays where a chat was condensed, with the summary behind it. */
export function Condensed({ it, again, onBack }: { it: Kept; /** It would be condensed again by itself. */ again: boolean; onBack?: () => void }) {
  return (
    <details className="condensed">
      <summary>{it.tokens ? `${it.tokens.toLocaleString()} tokens condensed` : "Chat condensed"}</summary>
      <p className="muted">The model remembers everything above as this summary{it.takes ? `, which takes ${it.takes.toLocaleString()} tokens` : ""}.</p>
      <Markdown text={it.summary} />
      {onBack && <button onClick={onBack}>Remember it word for word again</button>}
      {onBack && again && <p className="muted">If it does not fit then, it is condensed again with the next reply.</p>}
    </details>
  );
}
