import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CodeBar } from "./CodeBar";
import { api, type Download, type Found, type Overview, type Page, type Room, type Settings, type Version } from "../lib/api";
import { size } from "../lib/chats";
import { active, best, count, facts, type Fit, FITS, fitOf, guess, inMemory, left, linked, nice, PICKS, weights, whole } from "../lib/hub";
import { Markdown } from "../lib/markdown";
import { tidy } from "../lib/readme";
import { NeedsNewer } from "./EngineSetup";

const FOLDER = "kyanite.download-folder";
const SORTS = [
  ["trendingScore", "Popular now"],
  ["downloads", "Most downloaded"],
  ["likes", "Most liked"],
  ["lastModified", "Newest"],
] as const;

const faces = new Map<string, Promise<string | null>>();
/** The picture of who made a model, or their first letter. */
function Face({ of }: { of: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    setSrc(null);
    if (!faces.has(of)) faces.set(of, api.face(of).then((blob) => URL.createObjectURL(blob), () => null));
    void faces.get(of)!.then((url) => !gone && setSrc(url));
    return () => void (gone = true);
  }, [of]);
  return <span className="face">{src ? <img src={src} alt="" /> : of.slice(0, 1).toUpperCase()}</span>;
}

const Badge = ({ fit }: { fit: Fit | null }) => fit && <span className={`fit is-${fit}`}>{FITS[fit].name}</span>;

/** What it can do besides writing. */
const abilities = (m: Found) => [m.sees && "Pictures", m.tools && "Tools", m.reasons && "Reasoning"].filter(Boolean) as string[];

const pickOf = (id: string) => PICKS.find((p) => p.id === id);

/** Finds models on Hugging Face and brings them in. Nothing is asked there before this is opened. */
export function Explore({ overview, downloads, settings, start, change, onLook, onUse, onError }: { overview: Overview | null; downloads: Download[]; settings: Settings | null; start: string; change: (part: Partial<Settings>) => Promise<string | null>; onLook: () => Promise<unknown>; onUse: (file: string) => void; onError: (why: unknown) => void }) {
  const [find, setFind] = useState(start);
  const [sort, setSort] = useState<string>("trendingScore");
  const [picks, setPicks] = useState<Found[]>([]);
  const [found, setFound] = useState<Found[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [looking, setLooking] = useState(true);
  const [wrong, setWrong] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** Pressed in the list, and not just the one shown to begin with: in a narrow window it takes the list's place. */
  const [near, setNear] = useState(false);
  const [room, setRoom] = useState<Room | null>(null);
  const turn = useRef(0);

  const folders = settings?.model_folders.join("|");
  const settled = downloads.filter((d) => d.stage === "done").length;
  const measure = useCallback(() => api.room().then(setRoom, () => {}), []);
  useEffect(() => void measure(), [measure, folders, settled, downloads.length]);
  useEffect(() => {
    api.someModels(PICKS.map((p) => p.id)).then((said) => setPicks(PICKS.flatMap((p) => said.models.find((m) => m.id === p.id) ?? [])), () => {});
  }, []);

  const words = find.trim();
  const look = useCallback(() => {
    const mine = ++turn.current;
    setLooking(true);
    setWrong(null);
    api
      .findModels(linked(words) ?? words, sort)
      .then((said) => {
        if (mine !== turn.current) return;
        setFound(said.models);
        setNext(said.next);
      })
      .catch((e: Error) => mine === turn.current && (setWrong(e.message), setFound([]), setNext(null)))
      .finally(() => mine === turn.current && setLooking(false));
  }, [words, sort]);
  useEffect(() => {
    const link = linked(words);
    if (link) show(link);
    const timer = setTimeout(look, words ? 350 : 0);
    return () => clearTimeout(timer);
    // A new engine may know more of them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [look, words, overview?.installed]);
  const more = () => {
    const mine = turn.current;
    setLooking(true);
    api
      .findModels("", sort, next!)
      .then((said) => {
        if (mine !== turn.current) return;
        setFound((now) => [...now, ...said.models.filter((m) => !now.some((n) => n.id === m.id))]);
        setNext(said.next);
      })
      .catch(onError)
      .finally(() => mine === turn.current && setLooking(false));
  };
  const show = (id: string) => {
    setOpen(id);
    setNear(true);
  };

  const above = words ? [] : picks;
  const below = found.filter((m) => !above.some((p) => p.id === m.id));
  /** From a page that has nothing to run, to the ones that may. */
  const seek = (name: string) => {
    setFind(name);
    setOpen(null);
    setNear(false);
  };
  const shown = open ?? above[0]?.id ?? (above.length || looking ? null : below[0]?.id) ?? null;
  const line = (m: Found) => {
    const pick = pickOf(m.id);
    const about = guess(m);
    return (
      <button key={m.id} className={`found${m.id === shown ? " is-on" : ""}`} aria-current={m.id === shown} onClick={() => show(m.id)}>
        <Face of={m.by ?? m.maker} />
        <span>
          <strong>{pick?.name ?? nice(m.name)}</strong>
          <small>{facts(m)}</small>
        </span>
        {m.runs === false ? <span className="fit is-no">Not yet</span> : m.gated ? <span className="fit">Account</span> : about ? <Badge fit={fitOf(about, m, room)} /> : null}
      </button>
    );
  };
  return (
    <div className={`explore${near ? " is-near" : ""}`}>
      <div className="explore-list">
        <input value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Escape" && find && (e.stopPropagation(), setFind(""))} placeholder="Search Hugging Face, or paste a link" aria-label="Search Hugging Face" autoFocus />
        <Fetching downloads={downloads} onLook={onLook} onUse={onUse} onError={onError} onShow={show} />
        {above.length > 0 && (
          <section>
            <h3>Good ones to start with</h3>
            {above.map(line)}
          </section>
        )}
        <section>
          <div className="explore-sort">
            <h3>{words ? "Found" : "On Hugging Face"}</h3>
            <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Order">
              {SORTS.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          {below.map(line)}
          {wrong && (
            <div className="explore-none">
              <p>{wrong}</p>
              <button className="button" onClick={look}>
                Try again
              </button>
            </div>
          )}
          {!looking && !wrong && !below.length && <p className="muted explore-none">Nothing there that Kyanite could run. Try fewer words.</p>}
          {looking && <p className="muted explore-none">Looking…</p>}
          {next && !looking && (
            <button className="button explore-more" onClick={more}>
              Show more
            </button>
          )}
        </section>
      </div>
      <div className="explore-model" key={shown}>
        {shown && <Model id={shown} overview={overview} room={room} downloads={downloads} settings={settings} change={change} onBack={() => setNear(false)} onLook={onLook} onUse={onUse} onError={onError} onSeek={seek} />}
      </div>
    </div>
  );
}

/** What is being downloaded, was stopped, or has just come in. */
export function Fetching({ downloads, onLook, onUse, onError, onShow }: { downloads: Download[]; onLook: () => Promise<unknown>; onUse?: (file: string) => void; onError: (why: unknown) => void; onShow?: (model: string) => void }) {
  if (!downloads.length) return null;
  return (
    <section className="fetching">
      <h3>Downloads</h3>
      {downloads.map((d) => (
        <div key={d.id} className="fetching-one">
          <button className="fetching-name" onClick={() => onShow?.(d.model)} title={d.name}>
            {d.name}
          </button>
          <Progress of={d} onLook={onLook} onUse={onUse} onError={onError} />
        </div>
      ))}
    </section>
  );
}

function Progress({ of: d, onLook, onUse, onError }: { of: Download; onLook: () => Promise<unknown>; onUse?: (file: string) => void; onError: (why: unknown) => void }) {
  const does = (what: "pause" | "resume" | "remove") => api.download(what, d.id).then(onLook, onError);
  const [sure, setSure] = useState(false);
  const how = {
    waiting: "Waiting for its turn",
    fetching: [`${size(d.done)} of ${size(d.total)}`, d.speed && `${size(d.speed)}/s`, left(d)].filter(Boolean).join(" · "),
    checking: "Checking that it came in right…",
    paused: `Paused at ${size(d.done)} of ${size(d.total)}`,
    failed: d.problem ?? "It stopped.",
    done: "Ready to use",
  }[d.stage];
  return (
    <div className="progress">
      {d.stage !== "done" && <CodeBar max={d.total} value={d.done} still={!active(d)} label={`How far ${d.name} is`} />}
      <p className={d.stage === "failed" ? "is-bad" : ""} role={d.stage === "failed" ? "alert" : undefined}>
        {how}
      </p>
      <div className="progress-does">
        {active(d) && <button onClick={() => does("pause")}>Pause</button>}
        {d.stage === "paused" && <button onClick={() => does("resume")}>Continue</button>}
        {d.stage === "failed" && <button onClick={() => does("resume")}>Try again</button>}
        {d.stage === "done" && onUse && !d.helper && <button onClick={() => onUse(d.file)}>Use it in a chat</button>}
        {d.stage === "done" ? <button onClick={() => does("remove")}>Hide</button> : <button onClick={() => (sure || !d.done ? does("remove") : setSure(true))}>{sure ? "Yes, throw away what's here" : "Cancel"}</button>}
        {sure && d.stage !== "done" && <button onClick={() => setSure(false)}>Keep it</button>}
      </div>
    </div>
  );
}

function Model({ id, overview, room, downloads, settings, change, onBack, onLook, onUse, onError, onSeek }: { id: string; overview: Overview | null; room: Room | null; downloads: Download[]; settings: Settings | null; change: (part: Partial<Settings>) => Promise<string | null>; onBack: () => void; onLook: () => Promise<unknown>; onUse: (file: string) => void; onError: (why: unknown) => void; onSeek: (name: string) => void }) {
  const [page, setPage] = useState<Page | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [listed, setListed] = useState(false);
  const [eyes, setEyes] = useState(true);
  const [sent, setSent] = useState(false);
  const [into, setInto] = useState(() => localStorage.getItem(FOLDER) ?? "");
  const read = useCallback(() => {
    let gone = false;
    setWrong(null);
    api.hubModel(id).then((said) => !gone && setPage(said), (e: Error) => !gone && setWrong(e.message));
    return () => void (gone = true);
  }, [id]);
  // A new engine may know this model, so its page is read again.
  const engine = overview?.installed;
  useEffect(read, [read, engine]);
  const words = useMemo(() => (page ? tidy(page.words) : ""), [page]);
  const web = () => api.openLink(`https://huggingface.co/${id}`).catch(onError);
  const pick = pickOf(id);
  const name = pick?.name ?? nice(id.split("/")[1] ?? id);

  const head = (
    <>
      <button className="explore-back" onClick={onBack}>
        ← All models
      </button>
      <header className="model-head">
        <Face of={page?.by ?? id.split("/")[0]} />
        <div>
          <h2>{name}</h2>
          <p>{id}</p>
        </div>
        <button className="button" onClick={web}>
          Open on the web
        </button>
      </header>
    </>
  );
  if (!page)
    return (
      <>
        {head}
        {wrong ? (
          <div className="explore-none">
            <p>{wrong}</p>
            <button className="button" onClick={() => void read()}>
              Try again
            </button>
          </div>
        ) : (
          <p className="muted">Reading its page…</p>
        )}
      </>
    );

  const { versions } = page;
  const fit = (v: Version) => fitOf(inMemory(v, eyes, page), page, room);
  const first = best(versions, page, room);
  const chosen = versions.find((v) => v.name === picked) ?? first;
  const folders = settings?.model_folders ?? [];
  const folder = folders.includes(into) ? into : (folders[0] ?? "");
  const free = room?.folders.find((f) => f.path === folder)?.free ?? null;
  const going = chosen && downloads.find((d) => d.model === id && d.name === chosen.name);
  const total = chosen ? whole(chosen, eyes) : 0;
  const tight = free !== null && total > free;
  const toFolder = async (where: string) => {
    if (where !== "+") {
      localStorage.setItem(FOLDER, where);
      return setInto(where);
    }
    try {
      const { path } = await api.pick("Choose a folder to keep models in");
      if (!path) return;
      const why = folders.includes(path) ? null : await change({ model_folders: [...folders, path] });
      if (why) return onError(new Error(why));
      localStorage.setItem(FOLDER, path);
      setInto(path);
    } catch (e) {
      onError(e);
    }
  };
  const get = async () => {
    setSent(true);
    try {
      await api.startDownload({ model: id, version: chosen!.name, eyes: eyes && !!chosen!.eyes, folder });
      await onLook();
    } catch (e) {
      onError(e);
    }
    setSent(false);
  };
  const cannot = page.runs === false || chosen?.runs === false;
  const how = chosen && !cannot ? fit(chosen) : null;
  const called = (v: Version) => (!v.kind || versions.filter((o) => o.kind === v.kind).length > 1 ? v.name : v.kind);
  const about = [
    ["Size", page.weights ? `${weights(page.weights)} parameters` : ""],
    ["Remembers", page.context ? `up to ${page.context.toLocaleString("en")} tokens` : ""],
    ["Can do", abilities(page).join(", ")],
    ["License", page.license],
    ["Kind", page.family ?? ""],
  ].filter(([, what]) => what);
  return (
    <>
      {head}
      <p className="model-facts muted">
        {facts(page)} · {count(page.likes)} likes
      </p>
      <section className="card model-get">
        {page.gated ? (
          <>
            <p>Its maker wants you to sign in to Hugging Face and agree to something first, so Kyanite can't get this one for you. You can download it from its page, then put the .gguf file in one of your model folders.</p>
            <button className="button is-primary" onClick={web}>
              Open its page
            </button>
          </>
        ) : !chosen ? (
          <>
            <p>{page.raw ? "This page only has safetensors files, and Kyanite runs GGUF ones. Somebody may have made a GGUF version of the same model." : "There is no file here that Kyanite can run."}</p>
            {page.raw && (
              <button className="button is-primary" onClick={() => onSeek(page.name)}>
                Look for a GGUF version
              </button>
            )}
          </>
        ) : (
          <>
            <button className="version is-chosen" onClick={() => setListed(!listed)} aria-expanded={listed}>
              <span>
                {called(chosen)}
                {chosen === first && !cannot && how !== "no" && <em>Best for your PC</em>}
              </span>
              {cannot ? <span className="fit">Not yet</span> : <Badge fit={how ?? null} />}
              <small>{size(total)}</small>
              <i className={listed ? "is-open" : ""} />
            </button>
            {listed && (
              <div className="versions">
                <p className="muted">The same model, squeezed more or less. Smaller ones are faster and need less memory, bigger ones are a little more exact.</p>
                {versions.map((v) => (
                  <button
                    key={v.pieces[0].path}
                    className={`version${v === chosen ? " is-on" : ""}`}
                    title={v.name}
                    onClick={() => {
                      setPicked(v.name);
                      setListed(false);
                    }}
                  >
                    <span>
                      {called(v)}
                      {v === first && page.runs !== false && fit(v) !== "no" && <em>Best for your PC</em>}
                    </span>
                    {v.runs === false || page.runs === false ? <span className="fit">Not yet</span> : <Badge fit={fit(v)} />}
                    <small>{size(whole(v, eyes))}</small>
                  </button>
                ))}
              </div>
            )}
            {how && <p className="muted">{FITS[how].about}</p>}
            {cannot && <NeedsNewer key={`${engine} ${chosen.name}`} family={page.runs === false ? (page.family ?? "") : ""} squeezed={chosen.runs === false ? chosen.kind.replace(/^UD-/, "") : ""} overview={overview} own={!!settings?.engine_path} onError={onError} />}
            {going ? (
              <Progress of={going} onLook={onLook} onUse={onUse} onError={onError} />
            ) : (
              <>
                {chosen.eyes && (
                  <label className="model-eyes">
                    <input type="checkbox" checked={eyes} onChange={(e) => setEyes(e.target.checked)} />
                    Let it see pictures ({size(chosen.eyes.size)})
                  </label>
                )}
                <div className="model-into">
                  <select value={folder} onChange={(e) => void toFolder(e.target.value)} aria-label="Folder to put it in" title={folder}>
                    {folders.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                    <option value="+">Another folder…</option>
                  </select>
                  <button className={`button${cannot ? "" : " is-primary"}`} onClick={() => void get()} disabled={sent || !folder || tight}>
                    {sent ? "Starting…" : `Download ${size(total)}`}
                  </button>
                </div>
                {free !== null && <p className={tight ? "is-bad" : "muted"}>{tight ? `That drive has only ${size(free)} left. Choose a folder on another drive, or a smaller version.` : free - total < 10e9 ? `That drive has ${size(free)} left, so it would be nearly full after this.` : `${size(free)} free on that drive.`}</p>}
              </>
            )}
          </>
        )}
      </section>
      {about.length > 0 && (
        <dl className="model-about">
          {about.map(([what, is]) => (
            <div key={what}>
              <dt>{what}</dt>
              <dd>{is}</dd>
            </div>
          ))}
        </dl>
      )}
      {words && (
        <section className="model-words">
          <h3>From its page</h3>
          <Markdown text={words} />
        </section>
      )}
    </>
  );
}
