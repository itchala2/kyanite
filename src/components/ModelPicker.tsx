import { useEffect, useRef, useState } from "react";
import { api, type EngineStatus, HERE, type Model } from "../lib/api";
import { size } from "../lib/chats";

export function ModelPicker({
  models,
  offline,
  picked,
  engine,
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
  const mine = engine && picked?.place === HERE && engine.model === picked.id ? engine.stage : "idle";
  const spinning = sent || mine === "loading";
  const why = engine?.problem;
  useEffect(() => {
    if (spinning || !pressed.current) return;
    if (mine === "failed" && pressed.current === picked?.id) onError(why ?? "The model could not be loaded.");
    pressed.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it stops spinning
  }, [spinning]);
  const load = async (id: string) => {
    pressed.current = id;
    setSent(true);
    try {
      await api.load(id);
      await onLook();
    } catch (error) {
      pressed.current = null;
      onError(error);
    }
    setSent(false);
  };
  const unload = () => api.unload().then(onLook).catch(onError);
  const word = { idle: "not loaded", loading: "loading", ready: "loaded", failed: "failed" }[mine];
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
      {picked?.place === HERE && !picked.raw && (
        <span className={`pill is-${spinning ? "loading" : mine}`}>
          {spinning ? (
            <button className="spinner" onClick={unload} disabled={sent} aria-label="Loading. Press to stop" />
          ) : (
            <>
              <span className="pill-dot" />
              {word}
              {mine === "ready" ? <button onClick={unload}>Unload</button> : <button onClick={() => load(picked.id)}>Load</button>}
            </>
          )}
        </span>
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
