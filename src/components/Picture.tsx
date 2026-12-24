import { type MouseEvent as Pressed, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, type Attachment } from "../lib/api";
import { copyPicture, saveFile } from "../lib/save";

/** A small arrow that saves something as a file. */
export function Save({ what, save }: { what: string; save: () => Promise<boolean> }) {
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const on = useRef(true);
  useEffect(() => {
    on.current = true;
    return () => {
      on.current = false;
    };
  }, []);
  const show = (bad: boolean, text: string) => {
    if (!on.current) return;
    setSaid({ bad, text });
    setTimeout(() => on.current && setSaid(null), bad ? 6000 : 1600);
  };
  const go = () =>
    save().then(
      (done) => done && show(false, "Saved"),
      (why: Error) => show(true, why.message),
    );
  return (
    <button className={`save${said ? (said.bad ? " is-bad" : " is-done") : ""}`} onClick={go} aria-label={said?.text ?? `Save ${what}`} title={said?.text ?? `Save ${what}`}>
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={said ? (said.bad ? "M4.500 4.500l7 7M11.500 4.500l-7 7" : "M3.500 8.500l3 3 6-7") : "M8 2.500v7.500M4.800 7 8 10.200 11.200 7M3 13.300h10"} />
      </svg>
    </button>
  );
}

/** What a right click brings up, where you clicked. */
function Menu({ at, onClose, children }: { at: { x: number; y: number }; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState(at);
  useEffect(() => {
    const { width, height } = box.current!.getBoundingClientRect();
    setPlace({ x: Math.max(6, Math.min(at.x, window.innerWidth - width - 6)), y: Math.max(6, Math.min(at.y, window.innerHeight - height - 6)) });
    const away = (e: Event) => !box.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("mousedown", away, true);
    window.addEventListener("wheel", away, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", away, true);
      window.removeEventListener("wheel", away, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("keydown", key, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- it is made anew for each click
  }, [at]);
  return createPortal(
    <div className="popover-box menu picture-menu" role="menu" ref={box} style={{ left: place.x, top: place.y }}>
      {children}
    </div>,
    document.body,
  );
}

/** A picture in a chat. A click shows it large, a right click copies or saves it. */
export function Picture({ file, plain = false }: { file: Attachment; plain?: boolean }) {
  const { name, data, original } = file;
  const [large, setLarge] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  /** The picture at its full size, once it is wanted. The one in the chat may be smaller. */
  const [full, setFull] = useState<string | null>(null);
  const whole = original?.name === name ? original.id : null;
  const wanted = large || !!menu;
  useEffect(() => {
    if (!wanted || !whole) return;
    let gone = false;
    let url = "";
    api.kept(whole).then(
      (blob) => {
        if (gone) return;
        url = URL.createObjectURL(blob);
        const image = new Image();
        image.src = url;
        // Only once it can be drawn, so there is always a picture to see.
        image.decode().then(() => !gone && setFull(url), () => {});
      },
      () => {},
    );
    return () => {
      gone = true;
      setFull(null);
      // A copy being made still reads from it.
      setTimeout(() => URL.revokeObjectURL(url), 20_000);
    };
  }, [wanted, whole]);
  useEffect(() => {
    if (!large) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setLarge(false);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [large]);
  const [copied, setCopied] = useState(false);
  const attempt = (work: Promise<unknown>) => work.catch((why: Error) => (setBad(why.message || "That did not work."), setTimeout(() => setBad(null), 6000)));
  const copy = () => attempt(copyPicture(full ?? data).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1400))));
  const right = (e: Pressed) => {
    if (e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY });
  };
  const pick = (go: () => void) => () => {
    setMenu(null);
    go();
  };
  return (
    <span className="shot" onContextMenu={right}>
      <button className="shot-open" onClick={() => setLarge(true)} aria-label={`See ${name} larger`}>
        <img src={data} alt={name} />
      </button>
      {!plain && <Save what={name} save={() => saveFile(file)} />}
      {bad && !large && <small className="is-bad">{bad}</small>}
      {menu && (
        <Menu at={menu} onClose={() => setMenu(null)}>
          {!large && (
            <button role="menuitem" onClick={pick(() => setLarge(true))}>
              See it larger
            </button>
          )}
          <button role="menuitem" onClick={pick(copy)}>
            Copy picture
          </button>
          <button role="menuitem" onClick={pick(() => attempt(saveFile(file)))}>
            Save picture as…
          </button>
          {original && !whole && (
            <button role="menuitem" onClick={pick(() => attempt(api.save(original.name, { file: original.id })))}>
              Save all of {original.name}…
            </button>
          )}
        </Menu>
      )}
      {large &&
        createPortal(
          <div className="viewer" role="dialog" aria-label={name} onContextMenu={right} onClick={(e) => e.target === e.currentTarget && setLarge(false)}>
            <img src={full ?? data} alt={name} onClick={() => setLarge(false)} />
            <footer>
              <span>{bad ?? name}</span>
              <button className="button" onClick={copy}>
                {copied ? "Copied" : "Copy"}
              </button>
              <button className="button" onClick={() => attempt(saveFile(file))}>
                Save as…
              </button>
              <button className="button" autoFocus onClick={() => setLarge(false)}>
                Close
              </button>
            </footer>
          </div>,
          document.body,
        )}
    </span>
  );
}
