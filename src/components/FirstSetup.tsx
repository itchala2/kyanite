import { useEffect, useRef, useState } from "react";
import { CodeBar } from "./CodeBar";
import { api, type EngineKinds, type Model, type Overview, type Settings, usable } from "../lib/api";
import { size } from "../lib/chats";
import { ENGINES } from "./EngineSetup";
import { Fetching } from "./Explore";

const STOPPED = "kyanite.first-stopped";

/** All there is to see the first time: the engine getting itself, and where the models are. */
export function FirstSetup({ overview, settings, models, change, onSkip, onFind, onLook }: { overview: Overview; settings: Settings; models: Model[]; change: (part: Partial<Settings>) => Promise<string | null>; onSkip: () => void; onFind: () => void; onLook: () => Promise<unknown> }) {
  const [kinds, setKinds] = useState<EngineKinds | null>(null);
  const [stopped, setStopped] = useState(() => !!localStorage.getItem(STOPPED));
  const [picked, setPicked] = useState<string | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  /** Nothing in the folder but models the engine cannot read. */
  const [raw, setRaw] = useState(false);
  /** The folder just added had nothing in it. */
  const [bare, setBare] = useState(false);
  const { kind, done, total, unpacking, problem } = overview.setup;
  useEffect(() => {
    api.engineKinds().then(setKinds, (e: Error) => setWrong(e.message));
  }, []);

  const start = (which: string) => {
    localStorage.removeItem(STOPPED);
    setStopped(false);
    setWrong(null);
    api.startEngineSetup(which).catch((e: Error) => setWrong(e.message));
  };
  // By itself, once. Stopped by hand, it waits for a press, also the next time the app opens.
  const begun = useRef(false);
  const wanted = !!kinds?.available && !overview.installed && !kind && !problem && !stopped;
  useEffect(() => {
    if (!wanted || begun.current) return;
    begun.current = true;
    start(kinds!.fits);
  }, [wanted]);

  const stop = () => {
    localStorage.setItem(STOPPED, "1");
    setStopped(true);
    void api.stopEngineSetup().catch(() => {});
  };
  const addFolder = async () => {
    setBare(false);
    try {
      const { path } = await api.pick("Choose a folder with models in it");
      if (!path) return;
      const why = settings.model_folders.includes(path) ? null : await change({ model_folders: [...settings.model_folders, path] });
      setWrong(why);
      if (why) return;
      const found = (await api.modelsHere()).models;
      setBare(!usable(found).length);
      setRaw(found.some((m) => m.raw));
    } catch (e) {
      setWrong((e as Error).message);
    }
  };

  const failed = problem ?? (kind ? null : wrong);
  const chosen = picked ?? kinds?.fits ?? "";
  const room = (id: string) => size(kinds?.kinds.find((k) => k.id === id)?.size ?? 0);
  return (
    <section className="first">
      <h1>Setting up Kyanite</h1>
      <div className="first-part">
        {overview.installed ? (
          <p>
            <b>✓</b> The engine is ready.
          </p>
        ) : kinds && !kinds.available ? (
          <p>Kyanite can only get its engine by itself on Windows. Skip this, and choose a llama-server of your own in Settings, under Engine.</p>
        ) : failed ? (
          <>
            <p className="first-bad" role="alert">
              {failed}
            </p>
            {kinds && (
              <>
                <div className="first-row">
                  <button className="button is-primary" onClick={() => start(chosen)}>
                    Try again
                  </button>
                  <select value={chosen} onChange={(e) => setPicked(e.target.value)} aria-label="Kind of engine">
                    {kinds.kinds.map((k) => (
                      <option key={k.id} value={k.id}>
                        {ENGINES[k.id].name} ({room(k.id)}){k.id === kinds.fits ? ", fits your PC" : ""}
                      </option>
                    ))}
                  </select>
                </div>
                <p className="muted">If it keeps failing, try another kind. "For any graphics card" is a much smaller download.</p>
              </>
            )}
          </>
        ) : kind ? (
          <>
            <CodeBar max={total} value={unpacking ? undefined : done} label="How far the download is" />
            <div className="first-row">
              <span>{unpacking ? "Putting the engine in place…" : `Getting the engine that runs your models: ${size(done)} of ${size(total)}`}</span>
              {!unpacking && <button onClick={stop}>Stop</button>}
            </div>
          </>
        ) : stopped && kinds ? (
          <div className="first-row">
            <span>The engine that runs your models is still needed.</span>
            <button className="button is-primary" onClick={() => start(kinds.fits)}>
              Get it ({room(kinds.fits)})
            </button>
          </div>
        ) : (
          <CodeBar label="Getting ready" />
        )}
      </div>
      <div className="first-part">
        {models.length ? (
          <p>
            <b>✓</b> {models.length === 1 ? `Found ${models[0].name}.` : `Found ${models.length} models.`}
          </p>
        ) : (
          <div className="first-row">
            <span>{bare ? (raw ? "Those models are safetensors. Kyanite needs GGUF versions of them." : "There are no .gguf files in that folder.") : "Now a model. Get one here, or add the folder yours are in."}</span>
            <button className={`button${overview.downloads.length ? "" : " is-primary"}`} onClick={onFind}>
              Find a model
            </button>
            <button className="button" onClick={() => void addFolder()}>
              {bare ? "Add another folder" : "Add a folder"}
            </button>
          </div>
        )}
        <Fetching downloads={overview.downloads} onLook={onLook} onError={(e) => setWrong((e as Error).message)} onShow={onFind} />
      </div>
      <button className="first-skip" onClick={onSkip}>
        Skip for now
      </button>
    </section>
  );
}
