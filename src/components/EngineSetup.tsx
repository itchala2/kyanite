import { useCallback, useEffect, useState } from "react";
import { api, type EngineKinds, type NewEngine, type Overview } from "../lib/api";
import { size } from "../lib/chats";
import { CodeBar } from "./CodeBar";
import { Row } from "./Fields";

export const ENGINES: Record<string, { name: string; about: string }> = {
  cuda: { name: "For NVIDIA cards", about: "The quickest on an NVIDIA graphics card. A large download, with NVIDIA's own files in it." },
  vulkan: { name: "For any graphics card", about: "Works with AMD, Intel and NVIDIA cards. Without a card it uses the processor." },
  cpu: { name: "Processor only", about: "Leaves the graphics card alone. Slow with anything but small models." },
};

type Setup = Overview["setup"];

export function EngineProgress({ setup: now }: { setup: Setup }) {
  return (
    <div className="setup">
      <strong>{now.unpacking ? "Putting it in place…" : `Getting llama.cpp ${now.build}…`}</strong>
      <CodeBar max={now.total || 1} value={now.unpacking || !now.total ? undefined : now.done} label="How far the download is" />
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
}

/** A newer llama.cpp that came with an update of Kyanite, on its way in the background. */
export function EngineBanner({ setup, onProblem }: { setup: Setup; onProblem: (why: unknown) => void }) {
  if (!setup.auto || (!setup.kind && !setup.problem)) return null;
  const far = setup.total ? ` ${Math.min(100, Math.floor((setup.done / setup.total) * 100))}%` : "";
  return (
    <div className="banner is-update" role="status">
      <span>{setup.problem ? `llama.cpp was not updated, so Kyanite keeps using the one you have. ${setup.problem}` : setup.unpacking ? "Putting the new llama.cpp in place…" : `Getting the llama.cpp that goes with this version of Kyanite…${far}`}</span>
      {!setup.unpacking && (
        <button className="icon" onClick={() => void (setup.problem ? api.engineSeen() : api.stopEngineSetup()).catch(onProblem)} aria-label={setup.problem ? "Put this away" : "Don't update llama.cpp now"} title={setup.problem ? "Put this away" : "Don't update it now. You can still do it later, in Settings, under Engine"}>
          ×
        </button>
      )}
    </div>
  );
}

/** Which llama.cpp is in use, with a newer one or the one before it a press away. */
export function EngineVersion({ overview, onProblem }: { overview: Overview; onProblem: (why: string) => void }) {
  const [kinds, setKinds] = useState<EngineKinds | null>(null);
  const [newest, setNewest] = useState<NewEngine | null>(null);
  const [looking, setLooking] = useState(false);
  const { setup, installed, engine } = overview;
  useEffect(() => {
    setNewest(null);
    api.engineKinds().then(setKinds, () => {});
  }, [setup.kind, installed]);
  if (!kinds?.build || !kinds.available) return null;
  const { build, tested, before, after } = kinds;
  const attempt = (what: Promise<unknown>) => void what.catch((e: Error) => onProblem(e.message));
  const number = (name: string) => Number(name.replace(/^b/, "")) || 0;
  // One that was gone back from is offered by its own button.
  const behind = number(build) < number(tested) && tested !== after;
  const look = () => {
    setLooking(true);
    attempt(api.newestEngine().then(setNewest).finally(() => setLooking(false)));
  };
  const old = engine.version && engine.stage === "ready" && engine.version !== build;
  const says = [
    newest && !newest.newer ? "This is the newest version." : build === tested ? "This is the version Kyanite was tested with." : behind ? `Kyanite was tested with ${tested}, which is newer.` : "",
    old ? `The model that is loaded still runs on ${engine.version}. Load it again to use this one.` : "",
  ];
  return (
    <>
      <Row
        wide={!!setup.kind}
        title={`llama.cpp ${build}`}
        about={says.filter(Boolean).join(" ")}
      >
        {setup.kind ? (
          <EngineProgress setup={setup} />
        ) : (
          <span className="setup-row">
            {behind && (
              <button className="button is-primary" onClick={() => attempt(api.startEngineSetup(kinds.now ?? kinds.fits))}>
                Update to {tested}
              </button>
            )}
            {newest?.newer && newest.build !== tested ? (
              <button className="button" onClick={() => attempt(api.startEngineSetup(newest.kind, true))}>
                Get {newest.build}
                {newest.size ? ` (${size(newest.size)})` : ""}
              </button>
            ) : (
              !newest && (
                <button className="button" disabled={looking} onClick={look}>
                  {looking ? "Checking…" : "Check for the newest"}
                </button>
              )
            )}
          </span>
        )}
      </Row>
      {newest?.newer && newest.build !== tested && !setup.kind && <p className="muted engine-note">New versions run the newest models, but {newest.build} hasn't been tested with Kyanite. The one you have stays, so you can go back.</p>}
      {setup.problem && <p className="banner is-bad">{setup.problem}</p>}
      {!setup.kind && (before || after) && (
        <Row title="Other versions here" about="If something stopped working after an update, go back to the version before it. It is used from the next time a model is loaded.">
          <span className="setup-row">
            {before && (
              <button className="button" onClick={() => attempt(api.turnEngine(false))}>
                Go back to {before}
              </button>
            )}
            {after && (
              <button className="button" onClick={() => attempt(api.turnEngine(true))}>
                Use {after} again
              </button>
            )}
          </span>
        </Row>
      )}
    </>
  );
}

/** For a model the llama.cpp here is too old for: says whether a newer one can run it, and gets that. */
export function NeedsNewer({ family, squeezed, overview, own, onError }: { family: string; squeezed: string; overview: Overview | null; own: boolean; onError: (why: unknown) => void }) {
  const [newest, setNewest] = useState<NewEngine | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const look = useCallback(() => {
    let gone = false;
    setWrong(null);
    setNewest(null);
    if (!own) api.newestEngine(family, squeezed).then((said) => !gone && setNewest(said), (e: Error) => !gone && setWrong(e.message));
    return () => void (gone = true);
  }, [family, squeezed, own]);
  useEffect(look, [look]);
  if (own) return <p className="is-bad">The llama-server you chose in Settings can't run this model. A newer one may.</p>;
  if (overview?.setup.kind) return <EngineProgress setup={overview.setup} />;
  const failed = overview?.setup.problem;
  return (
    <>
      <p className="is-bad">
        {wrong ? `This model needs a newer llama.cpp. ${wrong}` : !newest ? "This model needs a newer llama.cpp. Checking for one…" : newest.knows === false || !newest.newer ? "llama.cpp can't run this model yet." : newest.knows ? "This model needs a newer llama.cpp." : "This model needs a newer llama.cpp. There is one, but Kyanite couldn't tell whether it runs this model."}
      </p>
      {failed && <p className="is-bad">{failed}</p>}
      {wrong ? (
        <button className="button" onClick={() => void look()}>
          Try again
        </button>
      ) : (
        newest?.newer &&
        newest.knows !== false && (
          <button className="button is-primary" onClick={() => void api.startEngineSetup(newest.kind, true).catch(onError)}>
            Update llama.cpp{newest.size ? ` (${size(newest.size)})` : ""}
          </button>
        )
      )}
    </>
  );
}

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

  // In Settings the version above it shows how far it is.
  if (now.kind && settings) return null;
  const wanted = picked ?? (settings ? kinds.now : null) ?? kinds.fits;
  const chosen = ENGINES[wanted] ? wanted : kinds.fits;
  const total = kinds.kinds.find((k) => k.id === chosen)?.size ?? 0;
  if (now.kind) return <EngineProgress setup={now} />;
  const same = settings && kinds.now === chosen && kinds.build === kinds.tested;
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
      {!settings && now.problem && <p className="banner is-bad">{now.problem}</p>}
      <button className={`button${settings ? "" : " is-primary"}`} onClick={() => api.startEngineSetup(chosen).catch((e: Error) => onProblem(e.message))}>
        {now.problem && !settings ? "Try again" : same ? "Get it again" : "Get it"} ({size(total)})
      </button>
      {settings && kinds.build === kinds.tested && overview.engine.stage !== "idle" && <p className="muted">A model that is loaded will be let go when the new engine is put in place.</p>}
    </div>
  );
}
