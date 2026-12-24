import { useEffect, useState } from "react";
import { api, type Loaded, type Lora, type Model, type Overview, type Settings } from "../lib/api";
import { size } from "../lib/chats";
import { Row } from "./Fields";

/** The model in memory now, and what it takes. */
export function LoadedModel({ overview, models, onProblem }: { overview: Overview | null; models: Model[]; onProblem: (why: string) => void }) {
  const [now, setNow] = useState<Loaded | null>(null);
  const engine = overview?.engine;
  const up = engine?.stage === "ready" || engine?.stage === "loading";
  useEffect(() => {
    if (!up) return setNow(null);
    let gone = false;
    const look = () => api.loaded().then((found) => !gone && setNow(found), () => {});
    look();
    const timer = setInterval(look, 2000);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [up]);
  const model = models.find((m) => m.id === engine?.model);
  if (!up)
    return (
      <div className="card">
        <Row title="No model is loaded" about={engine?.stage === "failed" ? engine.problem : "One loads when you say something to it, or when you press Load at the top of a chat."} />
      </div>
    );
  const others = now?.all && now.card !== null ? Math.max(0, now.all - now.card) : 0;
  const share = (bytes: number) => `${Math.min(100, (bytes / now!.total) * 100)}%`;
  return (
    <div className="card">
      <Row title={model?.name ?? "A model"} about={engine!.stage === "loading" ? "Loading." : `Loaded, and remembers ${engine!.info?.context.toLocaleString() ?? "?"} tokens.`}>
        <button className="button" onClick={() => api.unload().catch((e: Error) => onProblem(e.message))}>
          Unload
        </button>
      </Row>
      {now && (
        <div className="set-row is-wide">
          {now.total > 0 && now.card !== null && (
            <>
              <div className="context-bar">
                <i className="tone-4" style={{ width: share(now.card) }} />
                <i className="tone-6" style={{ width: share(others) }} />
              </div>
              <p>
                {size(now.card)} of {size(now.total)} on the {now.cards.join(" and ")}. Other programs use {size(others)} of it.
              </p>
            </>
          )}
          {now.ram !== null && <p>{size(now.ram)} of ordinary memory (RAM).</p>}
          {(now.lent ?? 0) > 400_000_000 && <p className="is-bad">The graphics card is full, so {size(now.lent!)} of what belongs on it is in ordinary memory, which is much slower. A smaller chat memory or fewer layers on the card should help.</p>}
        </div>
      )}
    </div>
  );
}

/** The add-ons one model is loaded with. */
export function Loras({ model, loras, chosen, onChange }: { model: Model; loras: Lora[]; chosen: Settings["tuning"][string]["loras"]; onChange: (chosen: Settings["tuning"][string]["loras"]) => void }) {
  const [moving, setMoving] = useState<{ path: string; strength: number } | null>(null);
  const wrong = (lora: Lora) => !!lora.family && !!model.family && lora.family !== model.family;
  const left = loras.filter((l) => !chosen.some((c) => c.path === l.path));
  return (
    <Row wide title="Add-ons (LoRAs)" about={loras.length ? "Small files that change how a model writes. Each only fits the kind of model it was made for. The strength can be changed while the model is loaded." : "Small files that change how a model writes. Put one, as a .gguf file, in a model folder and it shows up here."}>
      {chosen.map((c) => {
        const lora = loras.find((l) => l.path === c.path);
        const strength = moving?.path === c.path ? moving.strength : c.strength;
        const keep = () => {
          if (moving && moving.path === c.path) onChange(chosen.map((o) => (o.path === c.path ? moving : o)));
          setMoving(null);
        };
        return (
          <div key={c.path} className="lora">
            <span title={c.path}>
              {lora?.name ?? c.path.split(/[\\/]/).pop()}
              {!lora && <small className="is-bad">not in your model folders any more</small>}
              {lora && wrong(lora) && <small className="is-bad">made for {lora.base || lora.family}, so it will not fit</small>}
            </span>
            <input type="range" min={0} max={2} step={0.05} value={strength} onChange={(e) => setMoving({ path: c.path, strength: Number(e.target.value) })} onPointerUp={keep} onKeyUp={keep} onBlur={keep} aria-label={`Strength of ${lora?.name ?? "the add-on"}`} />
            <b>{strength.toFixed(2)}</b>
            <button onClick={() => onChange(chosen.filter((o) => o.path !== c.path))}>Remove</button>
          </div>
        );
      })}
      {left.length > 0 && (
        <select value="" onChange={(e) => onChange([...chosen, { path: e.target.value, strength: 1 }])} aria-label={`Add an add-on to ${model.name}`}>
          <option value="">Add one</option>
          {left.map((l) => (
            <option key={l.path} value={l.path}>
              {l.name}
              {wrong(l) ? ` (for ${l.base || l.family}, will not fit)` : l.base ? ` (for ${l.base})` : ""}
            </option>
          ))}
        </select>
      )}
    </Row>
  );
}
