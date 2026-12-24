import { useEffect, useState } from "react";
import { api, type EngineKinds, type Overview } from "../lib/api";
import { size } from "../lib/chats";

export const ENGINES: Record<string, { name: string; about: string }> = {
  cuda: { name: "For NVIDIA cards", about: "The quickest on an NVIDIA graphics card. A large download, with NVIDIA's own files in it." },
  vulkan: { name: "For any graphics card", about: "Works with AMD, Intel and NVIDIA cards. Without a card it uses the processor." },
  cpu: { name: "Processor only", about: "Leaves the graphics card alone. Slow with anything but small models." },
};

/** Gets llama.cpp, which runs the models. In `settings` it can also be swapped for another kind. */
export function EngineSetup({ overview, settings, onProblem }: { overview: Overview; settings?: boolean; onProblem: (why: string) => void }) {
  const [kinds, setKinds] = useState<EngineKinds | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const now = overview.setup;
  useEffect(() => {
    api.engineKinds().then(setKinds, () => {});
  }, [now.kind, overview.installed]);
  if (!kinds) return null;
  if (!kinds.available) return overview.installed ? null : <p className="muted">Kyanite can only get the engine by itself on Windows. Choose a llama-server of your own in Settings, under Engine.</p>;

  const wanted = picked ?? (settings ? kinds.now : null) ?? kinds.fits;
  const chosen = ENGINES[wanted] ? wanted : kinds.fits;
  const total = kinds.kinds.find((k) => k.id === chosen)?.size ?? 0;
  if (now.kind)
    return (
      <div className="setup">
        <strong>{now.unpacking ? "Putting it in place…" : "Getting the engine…"}</strong>
        <progress max={now.total} value={now.unpacking ? undefined : now.done} aria-label="How far the download is" />
        <div className="setup-row">
          <span className="muted">
            {size(now.done)} of {size(now.total)}
          </span>
          {!now.unpacking && (
            <button className="button" onClick={() => void api.stopEngineSetup()}>
              Stop
            </button>
          )}
        </div>
      </div>
    );
  const same = settings && kinds.now === chosen;
  return (
    <div className="setup">
      {!settings && (
        <>
          <strong>First, the engine</strong>
          <p>Kyanite runs models with llama.cpp, which is free and open. This gets the one that fits your PC, straight from its makers. It is needed once.</p>
        </>
      )}
      <select value={chosen} onChange={(e) => setPicked(e.target.value)} aria-label="Kind of engine">
        {kinds.kinds.map((k) => (
          <option key={k.id} value={k.id}>
            {ENGINES[k.id].name}
            {k.id === kinds.fits ? " (fits your PC)" : ""}
          </option>
        ))}
      </select>
      <p className="muted">{ENGINES[chosen].about}</p>
      {now.problem && <p className="banner is-bad">{now.problem}</p>}
      <button className={`button${settings ? "" : " is-primary"}`} onClick={() => api.startEngineSetup(chosen).catch((e: Error) => onProblem(e.message))}>
        {now.problem ? "Try again" : same ? "Get it again" : "Get it"} ({size(total)})
      </button>
      {settings && overview.engine.stage !== "idle" && <p className="muted">A model that is loaded will be let go when the new engine is put in place.</p>}
    </div>
  );
}
