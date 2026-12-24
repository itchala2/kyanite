import { useCallback, useEffect, useState } from "react";
import { api, type ChatLine } from "../lib/api";
import { asMarkdown, size, whole } from "../lib/chats";
import type { ListActions } from "./ChatList";
import { Row } from "./Fields";

const DAY = 86_400_000;
const AGES: [number, string][] = [
  [30, "a month"],
  [90, "three months"],
  [365, "a year"],
];

/** What Kyanite keeps on this PC, and the chats that were put away. */
export function StorageSettings({ home, act, onLines, onProblem }: { home: string; act: ListActions; onLines: () => void; onProblem: (why: string | null) => void }) {
  const [room, setRoom] = useState<Awaited<ReturnType<typeof api.storage>> | null>(null);
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [age, setAge] = useState(90);
  const [sure, setSure] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const look = useCallback(() => {
    api.storage().then(setRoom, () => {});
    api.chats().then(setLines, () => {});
  }, []);
  useEffect(look, [look]);
  const attempt = async (name: string, what: () => Promise<unknown>) => {
    onProblem(null);
    setNote(null);
    setSure(null);
    setBusy(name);
    try {
      await what();
    } catch (why) {
      onProblem((why as Error).message);
    }
    setBusy(null);
    look();
    onLines();
  };
  const away = lines.filter((l) => l.archived);
  const old = lines.filter((l) => !l.archived && !l.pinned && l.updated < Date.now() - age * DAY);
  const total = room && Object.entries(room).reduce((sum, [name, bytes]) => sum + (name === "models" ? 0 : bytes), 0);
  const saveAll = () =>
    attempt("save", async () => {
      const files = [];
      for (const line of lines) {
        const chat = whole(await api.chat(line.id));
        files.push({ name: chat.title, text: asMarkdown(chat) });
      }
      const { saved } = await api.exportMany(files);
      if (saved) setNote(`Saved ${saved} chat${saved === 1 ? "" : "s"}.`);
    });
  return (
    <>
      <div className="card">
        <Row title="On this PC" about={<>{total === null ? "Everything" : `${size(total)} together`} in <code>{home}</code></>}>
          <button className="button" onClick={() => api.openFolder().catch((e: Error) => onProblem(e.message))}>
            Open folder
          </button>
        </Row>
        {room && (
          <ul className="sizes">
            {(
              [
                ["chats", `${lines.length} chat${lines.length === 1 ? "" : "s"}`],
                ["files", "Files you put in chats"],
                ["undo", "Copies kept so changes can be undone"],
                ["skills", "Your skills"],
                ["engine", "Engine"],
                ["speech", "Speech"],
                ["models", "Models, in all your model folders"],
              ] as const
            )
              .filter(([name]) => room[name] > 0)
              .map(([name, label]) => (
                <li key={name}>
                  <span>{label}</span>
                  <b>{size(room[name])}</b>
                </li>
              ))}
          </ul>
        )}
      </div>
      {note && <p className="muted">{note}</p>}
      <div className="card">
        <Row title="Save all chats as files" about="One text file for each, in a folder you choose. Nothing is removed here.">
          <button className="button" disabled={!lines.length || !!busy} onClick={saveAll}>
            {busy === "save" ? "Saving" : "Save them"}
          </button>
        </Row>
        <Row
          title="Archive old chats"
          about={old.length ? `${old.length} ${old.length === 1 ? "has" : "have"} not been used for ${AGES.find(([d]) => d === age)![1]}. Pinned ones are left alone.` : `None has been left alone for ${AGES.find(([d]) => d === age)![1]}.`}
        >
          <span className="card-actions">
            <select value={age} onChange={(e) => setAge(Number(e.target.value))} aria-label="How old">
              {AGES.map(([days, name]) => (
                <option key={days} value={days}>
                  Older than {name}
                </option>
              ))}
            </select>
            <button
              className="button"
              disabled={!old.length || !!busy}
              onClick={() =>
                attempt("archive", async () => {
                  for (const line of old) await act.archive(line.id, true);
                })
              }
            >
              Archive
            </button>
          </span>
        </Row>
        {!!room?.undo && (
          <Row title="Clear what is kept for undoing" about="Changes models made to your files so far can then no longer be undone. The files stay as they are.">
            <button className="button" disabled={!!busy} onMouseLeave={() => setSure(null)} onClick={() => (sure === "undo" ? attempt("undo", api.clearUndo) : setSure("undo"))}>
              {sure === "undo" ? "Clear for good?" : `Clear ${size(room.undo)}`}
            </button>
          </Row>
        )}
      </div>
      <h3>Archived chats</h3>
      {!away.length && <p className="muted">None. Archive a chat from the ⋯ beside it, and it leaves the list but is kept here. Searching still finds it.</p>}
      {away.length > 0 && (
        <div className="card">
          <ul className="tool-list">
            {away.map((line) => (
              <li key={line.id}>
                <div>
                  <b>{line.title}</b>
                  <p>
                    {new Date(line.updated).toLocaleDateString()} · {size(line.size)}
                  </p>
                </div>
                <button className="button" onClick={() => act.open(line.id)}>
                  Open
                </button>
                <button className="button" disabled={!!busy} onClick={() => attempt("back", () => act.archive(line.id, false))}>
                  Bring back
                </button>
                <button className="button" disabled={!!busy} onMouseLeave={() => setSure(null)} onClick={() => (sure === line.id ? attempt("delete", () => act.remove(line.id)) : setSure(line.id))}>
                  {sure === line.id ? "Delete for good?" : "Delete"}
                </button>
              </li>
            ))}
          </ul>
          <button
            className="button is-bad"
            disabled={!!busy}
            onMouseLeave={() => setSure(null)}
            onClick={() =>
              sure === "all"
                ? attempt("delete", async () => {
                    for (const line of away) await act.remove(line.id);
                  })
                : setSure("all")
            }
          >
            {sure === "all" ? `Delete ${away.length === 1 ? "it" : `all ${away.length}`} for good?` : "Delete all archived chats"}
          </button>
        </div>
      )}
    </>
  );
}
