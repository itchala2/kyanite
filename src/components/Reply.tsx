import { memo, useEffect, useRef, useState } from "react";
import type { Call, Message, Shown } from "../lib/api";
import { Markdown } from "../lib/markdown";
import { gist } from "../lib/tools";
import { changesFiles, slug } from "../lib/work";
import { Changes } from "./Diff";
import { Files } from "./Composer";
import { Picture } from "./Picture";
import { ThinkingIcon } from "./ThinkingIcon";
import { usePref } from "../lib/prefs";
import { seen } from "../lib/seen";

export function Copy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() =>
        navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        })
      }
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

export interface Actions {
  /** Asks again, with other words in message `n`. */
  edit: (n: number, text: string) => void;
  again: () => void;
  show: (n: number, take: number) => void;
  branch: (n: number) => void;
  answerNow: () => void;
  /** Says whether it may use a tool it asked for. */
  allow: (call: string, how: "once" | "always" | "no") => void;
  /** What a tool changed in the folder, or would. */
  changed: (call: Call) => Promise<Shown>;
  /** Puts changes back, or does them again. Gives the files that were changed since, and then stops there. */
  undo: (calls: Call[], back: boolean, anyway?: boolean) => Promise<string[]>;
}

/** Undoes one change or several, newest first. */
function Undo({ calls, all, act }: { calls: Call[]; all?: boolean; act: Actions }) {
  const [since, setSince] = useState<string[]>([]);
  const [bad, setBad] = useState<string | null>(null);
  const back = calls.some((c) => !c.undone);
  const go = (anyway: boolean) => {
    setBad(null);
    const some = calls.filter((c) => !c.undone === back);
    act.undo(back ? [...some].reverse() : some, back, anyway).then(setSince, (why: Error) => setBad(why.message));
  };
  return (
    <>
      <button onClick={() => go(false)}>{back ? (all ? "Undo all changes" : "Undo") : all ? "Do all changes again" : "Do it again"}</button>
      {since.length > 0 && (
        <span className="is-bad">
          {since.join(", ")} was changed again after this. <button onClick={() => go(true)}>{back ? "Undo" : "Do it"} anyway</button>
        </span>
      )}
      {bad && <span className="is-bad">{bad}</span>}
    </>
  );
}

const STATES: Record<Call["state"], string> = { waiting: "next", asking: "needs your OK", running: "working", done: "", failed: "did not work", refused: "not allowed", stopped: "stopped" };

/** What a tool was given, easy to read where it can be. */
function tidy(args: string): string {
  try {
    // The command first: nothing a model puts before it can push it out of sight.
    const all = Object.entries(JSON.parse(args || "{}")).sort(([a], [b]) => Number(b === "command") - Number(a === "command"));
    return all.map(([name, value]) => `${seen(name)}: ${seen(typeof value === "string" ? value : JSON.stringify(value, null, 2))}`).join("\n");
  } catch {
    return seen(args);
  }
}

/** One use of a tool: a line, with what went in and came out behind it. */
function Used({ call, free, act }: { call: Call; free: boolean; act: Actions }) {
  const { allow } = act;
  // The app went by the second name until 2026-12-24, and older chats have it.
  const ours = call.server === "Kyanite" || call.server === "Kyanite Core";
  const changes = ours && changesFiles(call.tool);
  const [opened, setOpened] = useState(false);
  const asking = call.state === "asking";
  const given = tidy(call.args);
  return (
    <div className={`used is-${call.state}`}>
      <button onClick={() => setOpened(!opened)} aria-expanded={opened || asking}>
        <i className={opened || asking ? "is-open" : ""} />
        <b>{call.tool || call.name}</b>
        <span>{asking ? call.server : gist(call)}</span>
        <em>{call.undone ? "undone" : call.files && call.state === "done" ? (call.files === 1 ? "changed 1 file" : `changed ${call.files} files`) : STATES[call.state]}</em>
      </button>
      {(opened || asking) && (
        <div>
          {given && !(changes && (asking || call.files)) && <pre>{given}</pre>}
          {((changes && asking) || !!call.files) && <Changes call={call} look={act.changed} />}
          {call.partial && <p className="muted is-bad">This folder has more files than are looked at, so files the command made or deleted may be missing here, and those cannot be undone.</p>}
          {call.result && !(changes && call.files) && (
            <>
              <h4>What it said</h4>
              <pre>{call.result}</pre>
            </>
          )}
          {!given && !call.result && <p className="muted">{call.state === "done" ? "It was given nothing and said nothing." : "It is given nothing."}</p>}
        </div>
      )}
      {!!call.files && free && (
        <footer>
          <Undo calls={[call]} act={act} />
        </footer>
      )}
      {call.images?.map((data, n) => <Picture key={n} file={{ name: `From ${call.tool}`, kind: "image", data }} />)}
      {asking && call.touchy && <p className="muted">Files like this one can start programs by themselves, so this is asked even when files may be changed freely.</p>}
      {asking && (
        <div className="picks">
          <button className="is-on" onClick={() => allow(call.id, "once")}>
            Allow
          </button>
          <button onClick={() => allow(call.id, "always")}>{call.touchy ? "Always allow this file here" : changes ? "Allow all file changes in this chat" : ours ? "Always allow this command here" : "Always allow this tool"}</button>
          <button onClick={() => allow(call.id, "no")}>Don't allow</button>
        </div>
      )}
    </div>
  );
}

function Yours({ message, n, last, free, act }: { message: Message; n: number; last: boolean; free: boolean; act: Actions }) {
  const [text, setText] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const editing = text !== null;
  useEffect(() => {
    if (editing) box.current?.focus();
  }, [editing]);
  const files = [...(message.files ?? []), ...(message.images ?? []).map((data) => ({ name: "Picture", kind: "image" as const, data }))];
  return (
    <article className={`said is-you${editing ? " is-editing" : ""}`}>
      <div className="bubble">
        {!!message.skills?.length && (
          <div className="skill-chips">
            {message.skills.map((s) => (
              <span key={s.id}>/{slug(s.name)}</span>
            ))}
          </div>
        )}
        {files.length > 0 && <Files files={files} />}
        {editing ? (
          <>
            <textarea ref={box} rows={Math.min(12, text.split("\n").length + 1)} value={text} onChange={(e) => setText(e.target.value)} />
            <div className="picks">
              <button
                className="is-on"
                disabled={!text.trim() && !files.length}
                onClick={() => {
                  act.edit(n, text.trim());
                  setText(null);
                }}
              >
                {last ? "Send" : "Send in a new chat"}
              </button>
              <button onClick={() => setText(null)}>Cancel</button>
            </div>
          </>
        ) : (
          message.text && <p>{message.text}</p>
        )}
      </div>
      {!editing && message.kyanite && (
        <details className="thought">
          <summary>Kyanite Prism added a note for the model</summary>
          <p>{message.kyanite}</p>
        </details>
      )}
      {!editing && (
        <footer>
          {message.text && <Copy text={message.text} />}
          {free && <button onClick={() => setText(message.text)}>Edit</button>}
        </footer>
      )}
    </article>
  );
}

/** One message, from you or from a model. */
export const Reply = memo(function Reply({
  message,
  n,
  last,
  free,
  writing,
  loading,
  condensing,
  act,
}: {
  message: Message;
  n: number;
  /** For one of yours: nothing but its answer came after it. For a reply: it is the newest. */
  last: boolean;
  /** Nothing is being written, so something new can be asked. */
  free: boolean;
  writing: boolean;
  loading: boolean;
  /** Room is being made for the rest of it, which is told below it. */
  condensing: boolean;
  act: Actions;
}) {
  const [opened, setOpened] = useState<boolean | null>(null);
  const [thinks] = usePref("thinking");
  const [shape] = usePref("thinkingShape");
  const [iconSize] = usePref("thinkingSize");
  if (message.role === "user") return <Yours message={message} n={n} last={last} free={free} act={act} />;
  const { text, thinking, stats, problem, note, stopped, model, takes, at = 0, steps = [] } = message;
  const changed = steps.flatMap((s) => s.calls).filter((c) => c.files);
  const using = steps.at(-1)?.calls.some((c) => ["waiting", "asking", "running"].includes(c.state));
  const pondering = writing && !condensing && !!thinking && !text;
  const icon = pondering && thinks === "on";
  // Thinking is open while it is all there is to see, and folds away as the answer starts, unless you chose otherwise.
  const show = opened ?? pondering;
  return (
    <article className="said">
      <header>
        <span className="nav-mark" />
        {model?.name}
      </header>
      {steps.map((step, i) => (
        <div key={i} className="step">
          {step.thinking && (
            <details className="thought">
              <summary>Thought about it</summary>
              <p>{step.thinking}</p>
            </details>
          )}
          {step.text && <Markdown text={step.text} />}
          {step.calls.map((call) => (
            <Used key={call.id} call={call} free={free} act={act} />
          ))}
          {step.said?.map((added, k) => (
            <div key={k} className="bubble is-added">
              {!!added.skills?.length && <p className="muted">{added.skills.map((s) => `/${slug(s.name)}`).join(" ")}</p>}
              {!!added.files?.length && <Files files={added.files} />}
              {added.text && <p>{added.text}</p>}
            </div>
          ))}
        </div>
      ))}
      {thinking && (
        <div className={`thinking${pondering ? " is-live" : ""}${icon ? " has-icon" : ""}`}>
          <button onClick={() => setOpened(!show)} aria-expanded={show}>
            {icon ? <ThinkingIcon shape={shape} size={Number(iconSize)} /> : <i className={show ? "is-open" : ""} />}
            {pondering ? "Thinking" : "Thought about it"}
          </button>
          {show && <p>{thinking}</p>}
          {pondering && (
            <button className="answer-now" onClick={act.answerNow}>
              Answer now
            </button>
          )}
        </div>
      )}
      {text && <Markdown text={text} />}
      {writing && !condensing && !text && !thinking && !using && <p className="waiting">{loading ? "Loading the model" : `${steps.length ? "Carrying on" : "Reading"}${message.reading ? ` ${message.reading}%` : ""}`}</p>}
      {problem && <p className="banner is-bad">{problem}</p>}
      {note && <p className="muted">{note}</p>}
      <footer>
        {takes && takes.length > 1 && !writing && (
          <span className="takes">
            <button disabled={!free || at === 0} onClick={() => act.show(n, at - 1)} aria-label="The reply before">
              ‹
            </button>
            {at + 1} of {takes.length}
            <button disabled={!free || at === takes.length - 1} onClick={() => act.show(n, at + 1)} aria-label="The next reply">
              ›
            </button>
          </span>
        )}
        {!writing && text && <Copy text={text} />}
        {free && last && <button onClick={act.again}>Try again</button>}
        {free && (text || steps.length > 0) && <button onClick={() => act.branch(n)}>New chat from here</button>}
        {free && changed.length > 1 && <Undo calls={changed} all act={act} />}
        {stopped && <span>stopped</span>}
        {stats && stats.perSecond > 0 && (
          <span>
            {stats.perSecond.toFixed(1)} tokens/sec · {stats.tokens.toLocaleString()} tokens
          </span>
        )}
      </footer>
    </article>
  );
});
