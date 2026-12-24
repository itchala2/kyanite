import { useState } from "react";
import { api, type Overview, type Work } from "../lib/api";
import { MODES } from "../lib/work";
import { Popover } from "./Popover";

export const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** The folder this chat works in, and how freely. */
export function Folder({
  work,
  recent,
  usual,
  running,
  shaped,
  onChange,
  onStop,
  onError,
}: {
  work: Work | null;
  recent: string[];
  usual: Work["mode"];
  running: Overview["running"];
  /** Replies are held to a shape, which leaves no room for tools. */
  shaped: boolean;
  onChange: (work: Work | null) => void;
  onStop: (id: string) => void;
  onError: (why: unknown) => void;
}) {
  const [looking, setLooking] = useState(false);
  const use = async (folder: string) => {
    try {
      onChange({ mode: usual, allowed: [], ...(await api.aboutFolder(folder)) });
    } catch (why) {
      onError(why);
    }
  };
  const choose = async () => {
    setLooking(true);
    try {
      const { path } = await api.pick("Choose the folder to work in");
      if (path) await use(path);
    } catch (why) {
      onError(why);
    }
    setLooking(false);
  };
  const others = recent.filter((f) => f !== work?.folder).slice(0, 5);
  return (
    <Popover
      name="Folder"
      className="chip"
      label={
        <>
          <span className="chip-dim">Folder</span> <span className="chip-name">{work ? lastPart(work.folder) : "none"}</span>
          {running.length > 0 && <i className="chip-live" aria-label="Something is running" />}
        </>
      }
    >
      {(close) => (
        <div className="menu folder-menu">
          <h3>{work ? "Works in" : "Let the model work in a folder"}</h3>
          {work ? (
            <>
              <p>
                <code>{work.folder}</code>
              </p>
              {MODES.map((mode) => (
                <button key={mode.id} className={mode.id === work.mode ? "is-on" : ""} aria-pressed={mode.id === work.mode} onClick={() => onChange({ ...work, mode: mode.id })}>
                  <span>
                    {mode.name}
                    <small>{mode.about}</small>
                  </span>
                </button>
              ))}
              {work.mode === "all" && <p className="is-bad">A command can do anything on this PC that you can, also outside the folder.</p>}
              {shaped && <p className="is-bad">Replies are held to a set format in Chat settings. The model cannot use tools until that is off.</p>}
            </>
          ) : (
            <p>It can read and change the files in it, run commands and fix what goes wrong, asking you first. Its changes can be undone.</p>
          )}
          {running.length > 0 && <h3>Still running</h3>}
          {running.map((r) => (
            <div key={r.id} className="tool-row">
              <span>
                <b>{r.command}</b>
              </span>
              <button className="button" onClick={() => onStop(r.id)}>
                Stop
              </button>
            </div>
          ))}
          {others.length > 0 && <h3>{work ? "Change to" : "Used before"}</h3>}
          {others.map((folder) => (
            <button key={folder} title={folder} onClick={() => use(folder).then(close)}>
              <span>{lastPart(folder)}</span>
            </button>
          ))}
          <button disabled={looking} onClick={() => choose().then(close)}>
            <span>Choose {work || others.length ? "another" : "a"} folder</span>
          </button>
          {work && (
            <button
              onClick={() => {
                onChange(null);
                close();
              }}
            >
              <span>Stop working in it</span>
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}
