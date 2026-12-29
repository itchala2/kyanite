import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type EngineStatus, HERE, type Model, type OtherStatus, type Place, spilled } from "../lib/api";
import { size } from "../lib/chats";
import { type End, LoadingPill } from "../lib/loadingPill";
import { calm } from "../lib/prefs";
import { LOADED } from "./LogoBackdrop";

/** How the model is. While one loads its outline is the ring, which is also what stops it. */
function Pill({ look, title, loading, end, words, onStop, stopping, children }: { look: string; title?: string; loading: boolean; end: End; words: string; onStop: () => void; stopping: boolean; children: ReactNode }) {
  const pill = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const ring = useRef<LoadingPill>(null);
  const before = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    const made = (ring.current = new LoadingPill(pill.current!, canvas.current!, stop.current!));
    made.onFlash = () => window.dispatchEvent(new Event(LOADED));
    return () => {
      made.leave();
      before.current = null;
    };
  }, []);
  // Before the page is painted, so the words are never seen to change or jump.
  useLayoutEffect(() => {
    if (loading && !before.current) ring.current!.load(calm(), before.current === null);
    if (!loading && before.current) ring.current!.finish(end);
    before.current = loading;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `end` is only asked for when loading is over
  }, [loading]);
  useLayoutEffect(() => ring.current!.changed(), [words]);
  return (
    <span ref={pill} title={title} className="pill" data-look={look}>
      {children}
      <canvas ref={canvas} aria-hidden="true" />
      <button ref={stop} className="pill-stop" onClick={onStop} disabled={stopping || !loading} aria-label="Loading. Press to stop">
        <span>✕</span>
      </button>
    </span>
  );
}

export function ModelPicker({
  models,
  offline,
  picked,
  engine,
  other,
  added,
  onPick,
  onRefresh,
  onLook,
  onError,
  onAdd,
  onFind,
}: {
  models: Model[];
  offline: string[];
  picked: Model | null;
  engine: EngineStatus | null;
  /** The engine of your own that is running. */
  other: OtherStatus | null;
  /** The engines you added. */
  added: Place[];
  onPick: (model: Model) => void;
  onRefresh: () => Promise<void>;
  /** Asks the engine how it is doing now, and not at the next turn. */
  onLook: () => Promise<unknown>;
  onError: (why: unknown) => void;
  /** To the folders models are in. */
  onAdd: () => void;
  /** To where new ones are found. */
  onFind: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [looking, setLooking] = useState(false);
  /** Load was pressed and the engine has not said anything about it yet. */
  const [sent, setSent] = useState(false);
  /** Load was pressed for this one, so a failure is worth saying out loud. */
  const pressed = useRef<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key);
    };
  }, [open]);

  const refresh = () => {
    setLooking(true);
    onRefresh().finally(() => setLooking(false));
  };
  const own = added.find((p) => p.id === picked?.place);
  const mine = own ? (other?.id === own.id ? other.stage : "idle") : engine && picked?.place === HERE && engine.model === picked.id ? engine.stage : "idle";
  const spinning = sent || mine === "loading";
  const why = own ? other?.problem : engine?.problem;
  useEffect(() => {
    if (spinning || !pressed.current) return;
    if (mine === "failed" && pressed.current === picked?.id) onError(why ?? "The model could not be loaded.");
    pressed.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it stops spinning
  }, [spinning]);
  const load = async ({ id }: Model) => {
    pressed.current = id;
    setSent(true);
    try {
      await (own ? api.startEngine(own.id) : api.load(id));
      await onLook();
    } catch (error) {
      pressed.current = null;
      onError(error);
    }
    setSent(false);
  };
  const unload = () => (own ? api.stopEngine() : api.unload()).then(onLook).catch(onError);
  const word = { idle: "not loaded", loading: "loading", ready: "loaded", failed: "failed" }[mine];
  const gpu = mine === "ready" && !own ? engine?.gpu : null;
  // Layers can be put on a card that has no room for them. Part of it is then in ordinary memory all the same.
  const [full, setFull] = useState(false);
  const all = gpu?.percent === 100 && picked?.id;
  useEffect(() => {
    setFull(false);
    if (!all) return;
    let gone = false;
    api.loaded().then((now) => !gone && setFull(spilled(now, gpu)), () => {});
    return () => void (gone = true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each model that is loaded
  }, [all]);
  // While it loads, the words that turned to dust stay as they were.
  const said = { look: full ? "failed" : mine, words: full ? "VRAM full" : gpu ? `${gpu.percent}% GPU` : word };
  const kept = useRef(said);
  if (!spinning) kept.current = said;
  else if (mine === "ready") kept.current = { look: "idle", words: "not loaded" };
  const { look, words } = kept.current;
  const places = [...new Map(models.map((m) => [m.place, m.placeLabel]))];
  return (
    <div className="picker" ref={wrap}>
      <button className="picker-button" onClick={() => { setOpen(!open); if (!open) refresh(); }} aria-expanded={open}>
        <span>{picked?.name ?? "No model"}</span>
        <i className={open ? "is-open" : ""} />
      </button>
      {picked?.raw && (
        <span className="pill">
          <span className="pill-dot" />
          needs a GGUF version
        </span>
      )}
      {picked && (picked.place === HERE || own) && !picked.raw && (
        <Pill key={picked.id} look={look} title={gpu?.layers ? `${gpu.layers.join("/")} layers` : undefined} loading={spinning} end={mine === "ready" ? "loaded" : mine === "failed" ? "failed" : "stopped"} words={words} onStop={unload} stopping={sent}>
          <span className="pill-dot" />
          <span>{words}</span>
          {mine === "ready" && !spinning ? (
            <button onClick={unload}>Unload</button>
          ) : (
            <button onClick={() => load(picked)} disabled={spinning}>
              Load
            </button>
          )}
        </Pill>
      )}
      {open && (
        <div className="picker-menu">
          {places.map(([place, label]) => (
            <section key={place}>
              <h3>{label}</h3>
              {models
                .filter((m) => m.place === place)
                .map((m) => (
                  <button
                    key={m.id}
                    className={m === picked ? "is-on" : ""}
                    onClick={() => {
                      onPick(m);
                      setOpen(false);
                    }}
                  >
                    <span>{m.name}</span>
                    <small>
                      {m.raw ? "needs a GGUF version · " : m.vision ? "sees pictures · " : ""}
                      {m.size ? size(m.size) : ""}
                    </small>
                  </button>
                ))}
            </section>
          ))}
          {models.length === 0 && <p className="muted">No models found.</p>}
          {offline.map((label) => (
            <p key={label} className="muted">
              {label} is not answering.
            </p>
          ))}
          <footer>
            <button className="button" onClick={() => (setOpen(false), onAdd())}>
              + Add model
            </button>
            <button className="button" onClick={() => (setOpen(false), onFind())}>
              Find models
            </button>
            <i />
            <button className="button" onClick={refresh} disabled={looking}>
              {looking ? "Looking" : "Refresh"}
            </button>
          </footer>
        </div>
      )}
    </div>
  );
}
