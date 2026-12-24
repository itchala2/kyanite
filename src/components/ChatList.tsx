import { useEffect, useRef, useState } from "react";
import type { ChatLine } from "../lib/api";
import { Popover } from "./Popover";

export interface ListActions {
  open: (id: string) => void;
  rename: (id: string, title: string) => void;
  pin: (id: string, pinned: boolean) => void;
  archive: (id: string, archived: boolean) => Promise<void>;
  export: (id: string) => void;
  remove: (id: string) => Promise<void>;
  /** Not there where there are no windows to open. */
  popOut?: (id: string) => void;
}

function Line({ line, active, out, busy, asking, act }: { line: ChatLine; active: boolean; out: boolean; busy: boolean; asking: boolean; act: ListActions }) {
  const [name, setName] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const naming = name !== null;
  useEffect(() => {
    if (naming) box.current?.select();
  }, [naming]);
  if (naming) {
    const keep = () => {
      if (name.trim() && name.trim() !== line.title) act.rename(line.id, name.trim());
      setName(null);
    };
    return (
      <div className="chat-line is-naming">
        <input
          ref={box}
          value={name}
          aria-label="Name of the chat"
          onChange={(e) => setName(e.target.value)}
          onBlur={keep}
          onKeyDown={(e) => {
            if (e.key === "Enter") keep();
            if (e.key === "Escape") setName(null);
          }}
        />
      </div>
    );
  }
  return (
    <div className={`chat-line${active ? " is-active" : ""}`}>
      <button onClick={() => act.open(line.id)} onDoubleClick={() => setName(line.title)}>
        <span className={`nav-mark${busy ? " is-busy" : ""}`} />
        <span>{line.title}</span>
        {asking ? <em>needs your OK</em> : out ? <em>own window</em> : line.archived ? <em>archived</em> : null}
      </button>
      <Popover name={`More for ${line.title}`} className="more" label="⋯" side="right" down>
        {(close) => {
          const then = (what: () => void) => () => {
            what();
            close();
          };
          return (
            <div className="menu" onMouseLeave={() => setSure(false)}>
              <button onClick={then(() => setName(line.title))}>Rename</button>
              <button onClick={then(() => act.pin(line.id, !line.pinned))}>{line.pinned ? "Unpin" : "Pin to the top"}</button>
              {act.popOut && !out && <button onClick={then(() => act.popOut!(line.id))}>Open in its own window</button>}
              <button onClick={then(() => act.export(line.id))}>Save as a file</button>
              <button onClick={then(() => void act.archive(line.id, !line.archived))}>{line.archived ? "Bring back" : "Archive"}</button>
              <button className="is-bad" onClick={() => (sure ? then(() => act.remove(line.id))() : setSure(true))}>
                {sure ? "Delete for good?" : "Delete"}
              </button>
            </div>
          );
        }}
      </Popover>
    </div>
  );
}

export function ChatList({ lines: all, openId, out, busy, asking, find, act }: { lines: ChatLine[]; openId: string | null; out: string[]; busy: string | null; asking: string | null; find: string; act: ListActions }) {
  // Archived chats are found by searching, and listed in Settings under Storage.
  const lines = all.filter((l) => !l.archived || find.trim());
  const pinned = lines.filter((l) => l.pinned);
  const rest = lines.filter((l) => !l.pinned);
  const draw = (line: ChatLine) => <Line key={line.id} line={line} active={line.id === openId} out={out.includes(line.id)} busy={busy === line.id} asking={asking === line.id && line.id !== openId} act={act} />;
  return (
    <div className="chat-list">
      {pinned.length > 0 && <h3>Pinned</h3>}
      {pinned.map(draw)}
      {pinned.length > 0 && rest.length > 0 && <h3>Chats</h3>}
      {rest.map(draw)}
      {lines.length === 0 && <p className="muted">{find.trim() ? "No chat has those words." : "Your chats will be here. They are kept on this PC."}</p>}
    </div>
  );
}
