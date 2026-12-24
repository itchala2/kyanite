import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Attachment, Prompt } from "../lib/api";
import { read } from "../lib/files";
import { type Recording, record } from "../lib/mic";
import { usePref } from "../lib/prefs";
import { Popover } from "./Popover";
import { Waves } from "./Waves";

const LONG_PASTE = 5000;
/** What was being written in each chat, so looking at another does not lose it. */
const drafts = new Map<string, { text: string; files: Attachment[] }>();

export function Files({ files, onRemove }: { files: Attachment[]; onRemove?: (n: number) => void }) {
  return (
    <div className="files">
      {files.map((file, n) => (
        <div key={n} className={`file is-${file.kind}`}>
          {file.kind === "image" ? <img src={file.data} alt={file.name} /> : <i>{file.kind === "audio" ? "♪" : (/\.(\w{1,5})$/.exec(file.name)?.[1] ?? "text")}</i>}
          {file.kind !== "image" && (
            <span>
              <b>{file.name}</b>
              <small>{[file.pages && `${file.pages} page${file.pages === 1 ? "" : "s"}`, file.kind === "text" && `${file.data.length.toLocaleString()} letters`, file.note].filter(Boolean).join(" · ")}</small>
            </span>
          )}
          {onRemove && (
            <button onClick={() => onRemove(n)} aria-label={`Take ${file.name} off`}>
              ✕
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export function Composer({
  chatId,
  ready,
  sees,
  hears,
  busy,
  elsewhere,
  prompts,
  controls,
  meter,
  onSend,
  onStop,
  onPrompts,
}: {
  chatId: string;
  ready: boolean;
  /** null: nobody has said yet. */
  sees: boolean | null;
  hears: boolean | null;
  busy: boolean;
  /** Something else is being written: one at a time. */
  elsewhere: string | null;
  prompts: Prompt[];
  controls: ReactNode;
  meter: ReactNode;
  onSend: (text: string, files: Attachment[]) => void;
  onStop: () => void;
  onPrompts: () => void;
}) {
  const [text, setText] = useState(() => drafts.get(chatId)?.text ?? "");
  const [files, setFiles] = useState<Attachment[]>(() => drafts.get(chatId)?.files ?? []);
  const [reading, setReading] = useState(0);
  const [bad, setBad] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [enter] = usePref("enter");
  const [pasting] = usePref("paste");
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    drafts.set(chatId, { text, files });
  }, [chatId, text, files]);
  // ── Talking ─
  const [hearing, setHearing] = useState<"starting" | "on" | "finishing" | null>(null);
  const loud = useRef<number[]>([]);
  const recording = useRef<Recording | null>(null);
  /** What was written before and after the place the words go. */
  const around = useRef(["", ""]);
  const gone = useRef(false);
  const joined = (said: string) => {
    const [before, after] = around.current;
    if (!said) return before + after;
    return before + (before && !/\s$/.test(before) ? " " : "") + said + (after && !/^\s/.test(after) ? " " : "") + after;
  };
  const talk = async () => {
    setBad(null);
    loud.current = [];
    const el = box.current!;
    around.current = [text.slice(0, el.selectionStart), text.slice(el.selectionEnd)];
    setHearing("starting");
    try {
      const mine = await record({
        text: (said) => setText(joined(said)),
        level: (now) => loud.current.push(now),
        silent: () => setBad("No sound is coming in. Settings, under Talking, has which microphone is used."),
        ended: (why) => {
          if (why) {
            recording.current = null;
            setHearing(null);
            setBad(why);
          } else void hush();
        },
      });
      if (gone.current) return mine.drop();
      recording.current = mine;
      setHearing("on");
    } catch (why) {
      setHearing(null);
      setBad((why as Error).message);
    }
  };
  /** Stops listening. Gives the whole message as it is then, or null when that went wrong. */
  const hush = async (): Promise<string | null> => {
    const mine = recording.current;
    if (!mine) return null;
    recording.current = null;
    setHearing("finishing");
    try {
      const all = joined(await mine.stop());
      setText(all);
      return all;
    } catch (why) {
      setBad((why as Error).message);
      return null;
    } finally {
      setHearing(null);
      setTimeout(() => box.current?.focus());
    }
  };
  const flip = () => void (hearing === "on" ? hush() : hearing === null && talk());
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if (e.key.toLowerCase() === "m" && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      if (!e.repeat) flip();
    } else if (e.key === "Escape" && hearing === "on") {
      // Only the listening: a reply being written goes on.
      e.stopImmediatePropagation();
      void hush();
    }
  };
  useEffect(() => {
    gone.current = false;
    const press = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", press, true);
    return () => {
      window.removeEventListener("keydown", press, true);
      gone.current = true;
      recording.current?.drop();
      recording.current = null;
    };
  }, []);

  useEffect(() => {
    const el = box.current!;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 280)}px`;
  }, [text]);

  const add = (list: Iterable<File>) => {
    setBad(null);
    for (const file of list) {
      setReading((n) => n + 1);
      read(file)
        .then(
          (found) => setFiles((now) => [...now, ...found]),
          (why) => setBad(why instanceof Error ? why.message : `${file.name} could not be read.`),
        )
        .finally(() => setReading((n) => n - 1));
    }
  };
  const can = ready && !busy && !elsewhere && !reading && (text.trim() !== "" || files.length > 0 || hearing === "on") && hearing !== "starting" && hearing !== "finishing";
  const send = async () => {
    if (!can) return;
    const words = hearing ? await hush() : text;
    if (words === null || gone.current || (!words.trim() && !files.length)) return;
    onSend(words.trim(), files);
    setText("");
    setFiles([]);
    setBad(null);
  };
  const lost = [sees === false && files.some((f) => f.kind === "image") && "see pictures", hears === false && files.some((f) => f.kind === "audio") && "hear sound"].filter(Boolean).join(" or ");

  return (
    <div
      className={`composer${over ? " is-over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        add([...e.dataTransfer.files]);
      }}
    >
      {files.length > 0 && <Files files={files} onRemove={(n) => setFiles(files.filter((_, i) => i !== n))} />}
      {reading > 0 && <p className="muted waiting">Reading the file</p>}
      {bad && <p className="muted is-bad">{bad}</p>}
      {lost && <p className="muted is-bad">The model picked now cannot {lost}. It will be sent the words only.</p>}
      <textarea
        ref={box}
        rows={1}
        autoFocus
        value={text}
        // Two would be writing in it at once.
        readOnly={hearing !== null}
        placeholder={over ? "Drop it here" : hearing === "starting" ? "Waiting for the microphone" : hearing ? "Listening" : ready ? "Say something" : "Pick a model first"}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const { files: pasted } = e.clipboardData;
          const words = e.clipboardData.getData("text/plain");
          if (pasted.length && !words) {
            e.preventDefault();
            add([...pasted]);
          } else if (pasting === "on" && words.length > LONG_PASTE) {
            e.preventDefault();
            setFiles((now) => [...now, { name: "Pasted text", kind: "text", data: words }]);
          }
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          if (enter !== "on" && !e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          send();
        }}
      />
      <div className="composer-foot">
        <Popover name="Add something" className="plus" label="+">
          {(close) => (
            <div className="menu">
              <button
                onClick={() => {
                  picker.current?.click();
                  close();
                }}
              >
                <span>Files</span>
                <small>pictures, PDFs, documents, code, sound</small>
              </button>
              <h3>Saved prompts</h3>
              {prompts.map((prompt) => (
                <button
                  key={prompt.id}
                  onClick={() => {
                    setText((now) => (now.trim() ? `${now.trimEnd()}\n\n${prompt.text}` : prompt.text));
                    close();
                    box.current?.focus();
                  }}
                >
                  <span>{prompt.name}</span>
                </button>
              ))}
              <button onClick={onPrompts}>
                <small>{prompts.length ? "Change them" : "Write one to use again"}</small>
              </button>
            </div>
          )}
        </Popover>
        <input
          ref={picker}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            add([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        {controls}
        <span className="muted">{elsewhere ?? ""}</span>
        {meter}
        {(hearing === "on" || hearing === "finishing") && <Waves loud={loud} leaving={hearing === "finishing"} />}
        <button
          className={`mic${hearing ? ` is-${hearing}` : ""}`}
          onClick={flip}
          disabled={hearing === "starting" || hearing === "finishing"}
          aria-pressed={hearing === "on"}
          aria-label={hearing === "on" ? "Stop listening" : hearing === "finishing" ? "Writing out the last words" : "Talk (Ctrl M)"}
        >
          {hearing === "finishing" ? (
            <span className="spinner" />
          ) : hearing === "on" ? (
            <i />
          ) : (
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
              <rect x="5.7" y="1.5" width="4.6" height="8" rx="2.3" />
              <path d="M3.2 7.6a4.8 4.8 0 0 0 9.6 0M8 12.4v2.1" />
            </svg>
          )}
        </button>
        {busy ? (
          <button className="button" onClick={onStop}>
            Stop
          </button>
        ) : (
          <button className="button is-primary" disabled={!can} onClick={send}>
            Send
          </button>
        )}
      </div>
    </div>
  );
}
