import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dictation } from "../lib/dictation";
import { api, type Attachment, type Prompt, type Skill } from "../lib/api";
import { read } from "../lib/files";
import { type Recording, record } from "../lib/mic";
import { saveFile } from "../lib/save";
import { usePref } from "../lib/prefs";
import type { Draft, Queued } from "../lib/windows";
import { doubt, slug } from "../lib/work";
import { Picture, Save } from "./Picture";
import { Popover } from "./Popover";
import { Waves } from "./Waves";

const LONG_PASTE = 5000;
/** What was being written in each chat, so looking at another does not lose it. */
export const drafts = new Map<string, Draft>();

export function Files({ files, onRemove }: { files: Attachment[]; onRemove?: (n: number) => void }) {
  return (
    <div className="files">
      {files.map((file, n) => (
        <div key={n} className={`file is-${file.kind}`}>
          {file.kind === "image" ? <Picture file={file} plain={!!onRemove} /> : <i>{file.kind === "audio" ? "♪" : (/\.(\w{1,5})$/.exec(file.name)?.[1] ?? "text")}</i>}
          {file.kind !== "image" && (
            <span>
              <b>{file.name}</b>
              <small>{[file.pages && `${file.pages} page${file.pages === 1 ? "" : "s"}`, file.kind === "text" && `${file.data.length.toLocaleString()} letters`, file.note].filter(Boolean).join(" · ")}</small>
            </span>
          )}
          {!onRemove && file.kind !== "image" && <Save what={file.name} save={() => saveFile(file)} />}
          {onRemove && (
            <button className="take-off" onClick={() => onRemove(n)} aria-label={`Take ${file.name} off`}>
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
  skills,
  folder,
  controls,
  meter,
  queue,
  onSend,
  onQueue,
  onNow,
  onUnqueue,
  onStop,
  onPrompts,
  onSkills,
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
  skills: Skill[];
  /** The chat works in a folder. */
  folder: boolean;
  controls: ReactNode;
  meter: ReactNode;
  /** What was said while it was busy, and waits. */
  queue: Queued[];
  onSend: (text: string, files: Attachment[], skills: Skill[]) => void;
  /** The same while it is busy. */
  onQueue: (text: string, files: Attachment[], skills: Skill[]) => void;
  onNow: (it: Queued) => void;
  onUnqueue: (it: Queued) => void;
  onStop: () => void;
  onPrompts: () => void;
  onSkills: () => void;
}) {
  const [text, putText] = useState(() => drafts.get(chatId)?.text ?? "");
  const dictation = useRef<Dictation | null>(null);
  /** Changes the text by hand. What is being said goes on after it. */
  const setText = (next: string | ((now: string) => string)) => {
    const said = dictation.current;
    if (!said) return putText(next);
    const now = typeof next === "string" ? next : next(said.shown);
    said.change(now);
    putText(now);
  };
  const [files, setFiles] = useState<Attachment[]>(() => drafts.get(chatId)?.files ?? []);
  const [picked, setPicked] = useState<Skill[]>(() => drafts.get(chatId)?.skills ?? []);
  /** Which skill in the list Enter takes, and whether the list was sent away. */
  const [mark, setMark] = useState(0);
  const [shut, setShut] = useState(false);
  const [reading, setReading] = useState(0);
  const [bad, setBad] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [enter] = usePref("enter");
  const [pasting] = usePref("paste");
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    drafts.set(chatId, { text, files, skills: picked });
  }, [chatId, text, files, picked]);
  // ── Skills ─
  const wanted = /^\/(\S*)$/.exec(text)?.[1].toLowerCase();
  const left = skills.filter((s) => !picked.some((p) => p.id === s.id));
  const list = wanted === undefined || shut ? null : left.filter((s) => slug(s.name).includes(wanted)).sort((a, b) => Number(slug(b.name).startsWith(wanted)) - Number(slug(a.name).startsWith(wanted)));
  const at = Math.min(mark, (list?.length ?? 1) - 1);
  const pick = (skill: Skill, rest = "") => {
    setPicked((now) => [...now, skill]);
    setText(rest);
    setMark(0);
    setTimeout(() => box.current?.focus());
  };
  const write = (now: string) => {
    setShut(false);
    // Its whole name and a space, or pasted with what to do.
    const [, name, rest] = /^\/(\S+)\s([\s\S]*)$/.exec(now) ?? [];
    const skill = name && left.find((s) => slug(s.name) === name.toLowerCase());
    if (skill) pick(skill, rest);
    else setText(now);
  };
  // ── Talking ─
  const [hearing, setHearing] = useState<"starting" | "on" | "finishing" | null>(null);
  const loud = useRef<number[]>([]);
  const recording = useRef<Recording | null>(null);
  /** Where you are in the box, to be put back there once the words are in. */
  const caret = useRef<[number, number] | null>(null);
  const typing = useRef(false);
  const gone = useRef(false);
  const hear = (all: string) => {
    const said = dictation.current!;
    const el = box.current;
    const point = said.point;
    const was = said.shown.length;
    const now = said.hear(all);
    if (el && now !== el.value) {
      // Before the words it stays, after them it moves along with what is there.
      const move = (at: number) => (at < point ? at : Math.max(0, at + now.length - was));
      caret.current = [move(el.selectionStart), move(el.selectionEnd)];
    }
    putText(now);
    return now;
  };
  useLayoutEffect(() => {
    if (caret.current && document.activeElement === box.current) box.current!.setSelectionRange(...caret.current);
    caret.current = null;
  }, [text]);
  const talk = async () => {
    setBad(null);
    loud.current = [];
    const el = box.current!;
    dictation.current = new Dictation(text, el.selectionStart, el.selectionEnd);
    setHearing("starting");
    try {
      const mine = await record({
        // Not into the middle of a letter that takes several keys.
        text: (said) => void (typing.current || !dictation.current || hear(said)),
        level: (now) => loud.current.push(now),
        silent: () => setBad("No sound is coming in. Settings, under Talking, has which microphone is used."),
        ended: (why) => {
          if (why) {
            recording.current = null;
            dictation.current = null;
            setHearing(null);
            setBad(why);
          } else void hush();
        },
      });
      if (gone.current) return mine.drop();
      recording.current = mine;
      setHearing("on");
    } catch (why) {
      dictation.current = null;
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
      return hear(await mine.stop());
    } catch (why) {
      setBad((why as Error).message);
      return null;
    } finally {
      dictation.current = null;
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
          async (found) => {
            const name = file.name || found[0].name;
            // Without it the file still goes along, only not whole.
            const id = await api.keep(file).catch(() => null);
            setFiles((now) => [...now, ...found.map((f) => (id ? { ...f, original: { id, name } } : f))]);
          },
          (why) => setBad(why instanceof Error ? why.message : `${file.name} could not be read.`),
        )
        .finally(() => setReading((n) => n - 1));
    }
  };
  const can = ready && !elsewhere && !reading && (text.trim() !== "" || files.length > 0 || picked.length > 0 || hearing === "on") && hearing !== "starting" && hearing !== "finishing";
  const free = useRef(!busy);
  free.current = !busy;
  /** Back in the box, in front of what is there. */
  const change = (it: Queued) => {
    setText((now) => [it.text, now].filter((t) => t.trim()).join("\n\n"));
    setFiles((now) => [...it.files, ...now]);
    setPicked((now) => [...it.skills.filter((s) => !now.some((n) => n.id === s.id)), ...now]);
    onUnqueue(it);
    setTimeout(() => box.current?.focus());
  };
  const send = async () => {
    if (!can) return;
    const words = hearing ? await hush() : text;
    if (words === null || gone.current || (!words.trim() && !files.length && !picked.length)) return;
    // As it is by now: the reply may have ended while the last words were written out.
    (free.current ? onSend : onQueue)(words.trim(), files, picked);
    setText("");
    setFiles([]);
    setPicked([]);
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
      {list && (
        <div className="slash" role="listbox" aria-label="Skills">
          {list.map((skill, n) => (
            <button key={skill.id} role="option" aria-selected={n === at} className={n === at ? "is-on" : ""} ref={(el) => void (n === at && el?.scrollIntoView({ block: "nearest" }))} onMouseMove={() => setMark(n)} onClick={() => pick(skill)}>
              <b>/{slug(skill.name)}</b>
              <span>{skill.about}</span>
              {doubt(skill, folder) && <em>{doubt(skill, folder)}</em>}
            </button>
          ))}
          {!list.length && <p className="muted">{skills.length ? "No skill by that name." : "You have no skills yet."}</p>}
          <button onClick={onSkills}>
            <span>{skills.length ? "Add or change skills" : "Add your first skill"}</span>
          </button>
        </div>
      )}
      {queue.length > 0 && (
        <ul className="queue" aria-label="Waiting to be sent">
          {queue.map((it) => (
            <li key={it.id}>
              <span title={it.text}>{[it.skills.map((s) => `/${slug(s.name)}`).join(" "), it.text, it.files.length && `${it.files.length} ${it.files.length === 1 ? "file" : "files"}`].filter(Boolean).join(" · ")}</span>
              {it.now && busy ? <small>Goes in after this step</small> : <button onClick={() => onNow(it)}>{busy ? "Send now" : "Send"}</button>}
              <button onClick={() => change(it)}>Edit</button>
              <button onClick={() => onUnqueue(it)} aria-label="Don't send this">
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      {picked.length > 0 && (
        <div className="skill-chips">
          {picked.map((skill) => (
            <span key={skill.id}>
              /{slug(skill.name)}
              <button onClick={() => setPicked(picked.filter((p) => p !== skill))} aria-label={`Take ${skill.name} off`}>
                ✕
              </button>
            </span>
          ))}
        </div>
      )}
      {files.length > 0 && <Files files={files} onRemove={(n) => setFiles(files.filter((_, i) => i !== n))} />}
      {reading > 0 && <p className="muted waiting">Reading the file</p>}
      {bad && <p className="muted is-bad">{bad}</p>}
      {lost && <p className="muted is-bad">The model picked now cannot {lost}. It will be sent the words only.</p>}
      <textarea
        ref={box}
        rows={1}
        autoFocus
        value={text}
        onCompositionStart={() => (typing.current = true)}
        onCompositionEnd={() => (typing.current = false)}
        placeholder={over ? "Drop it here" : hearing === "starting" ? "Waiting for the microphone" : hearing ? "Listening" : ready ? (busy ? "Add something while it works" : picked.length ? "What should it do?" : skills.length ? "Say something, or type / for a skill" : "Say something") : "Pick a model first"}
        onChange={(e) => write(e.target.value)}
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
          if (list && !e.nativeEvent.isComposing) {
            const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
            if (step && list.length) {
              e.preventDefault();
              return setMark((at + step + list.length) % list.length);
            }
            if ((e.key === "Enter" || e.key === "Tab") && list[at] && !e.shiftKey) {
              e.preventDefault();
              return pick(list[at]);
            }
            if (e.key === "Escape") {
              e.stopPropagation();
              return setShut(true);
            }
          }
          if (e.key === "Backspace" && !text && picked.length) return setPicked(picked.slice(0, -1));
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
              <button
                onClick={() => {
                  // The list opens above where you type.
                  if (!text.trim()) write("/");
                  else onSkills();
                  close();
                  box.current?.focus();
                }}
              >
                <span>A skill</span>
                <small>or type /</small>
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
        {busy && (
          <button className="button" onClick={onStop}>
            Stop
          </button>
        )}
        {(!busy || can) && (
          <button className="button is-primary" disabled={!can} onClick={send}>
            Send
          </button>
        )}
      </div>
    </div>
  );
}
