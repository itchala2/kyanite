import { type ReactNode, useEffect, useState } from "react";
import { ACCENTS, drift, DRIFT_SECONDS, setDrift, useAccent } from "../lib/accent";
import { api, HERE, type Model, type Overview, type ServerState, type Settings, type Tuning } from "../lib/api";
import { usePref } from "../lib/prefs";
import { effortName } from "./Effort";
import { Area, Field, Picks, Row, Switch, whole } from "./Fields";
import { Logo } from "./Logo";
import { ToolSettings } from "./ToolSettings";

export type Tab = "chats" | "models" | "tools" | "places" | "prompts" | "look" | "speech" | "keys" | "about";
/** The words beside each name are what searching finds it by. */
const TABS: { id: Tab; name: string; words: string }[] = [
  { id: "chats", name: "New chats", words: "instructions system prompt reasoning effort thinking temperature reply limit enter send paste default" },
  { id: "models", name: "Models", words: "folder gguf memory context graphics card gpu layers sleep idle unload options engine" },
  { id: "tools", name: "Tools", words: "mcp server plugin connector web search kyanite feed agents allow ask permission command key" },
  { id: "places", name: "Other places", words: "remote server address key api blade linux computer ollama cloud provider" },
  { id: "prompts", name: "Saved prompts", words: "text reuse template" },
  { id: "look", name: "Appearance", words: "colour color opal theme logo startup animation motion glass solid size zoom" },
  { id: "speech", name: "Talking", words: "speech voice microphone mic dictate listen audio" },
  { id: "keys", name: "Shortcuts", words: "keyboard keys" },
  { id: "about", name: "Engine and files", words: "llama.cpp version log folder data problem about" },
];
const UNTUNED: Tuning = { context: null, gpu_layers: null, small_memory: false, extra: "" };
const fresh = () => `p-${Date.now().toString(36)}`;

export function SettingsPage({
  settings,
  models,
  servers,
  overview,
  tab,
  onTab,
  onChange,
  onClose,
}: {
  settings: Settings | null;
  models: Model[];
  servers: Record<string, ServerState>;
  overview: Overview | null;
  tab: Tab;
  onTab: (tab: Tab) => void;
  /** Says what was wrong, or null when it was kept. */
  onChange: (part: Partial<Settings>) => Promise<string | null>;
  onClose: () => void;
}) {
  const [find, setFind] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  // What went wrong in one section has no place over another.
  useEffect(() => setProblem(null), [tab]);
  const change = (part: Partial<Settings>) => onChange(part).then((why) => (setProblem(why), why === null));
  const words = find.trim().toLowerCase();
  const shown = TABS.filter((t) => !words || t.name.toLowerCase().includes(words) || t.words.includes(words));
  const at = shown.find((t) => t.id === tab) ?? shown[0];
  const page: Record<Tab, () => ReactNode> = {
    chats: () => <NewChats settings={settings!} change={change} />,
    models: () => <Models settings={settings!} models={models.filter((m) => m.place === HERE)} change={change} onProblem={setProblem} />,
    tools: () => <ToolSettings settings={settings!} states={servers} kyanite={!!overview?.kyanite} change={change} />,
    places: () => <Places settings={settings!} change={change} />,
    prompts: () => <Prompts settings={settings!} change={change} />,
    look: () => <Look />,
    speech: () => <Talking settings={settings!} overview={overview} change={change} />,
    keys: () => <Keys />,
    about: () => <About settings={settings!} overview={overview} change={change} onProblem={setProblem} />,
  };
  return (
    <div className="settings-page">
      <nav>
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search settings" aria-label="Search settings" />
        {shown.map((t) => (
          <button key={t.id} className={t === at ? "is-on" : ""} onClick={() => onTab(t.id)}>
            {t.name}
          </button>
        ))}
        {!at && <p className="muted">Nothing by that name.</p>}
      </nav>
      <div className="settings-body" key={at?.id}>
        {problem && <p className="banner is-bad">{problem}</p>}
        {at && <h2>{at.name}</h2>}
        {at && settings && page[at.id]()}
      </div>
    </div>
  );
}

export type Change = (part: Partial<Settings>) => Promise<boolean>;

function NewChats({ settings, change }: { settings: Settings; change: Change }) {
  const { defaults } = settings;
  const set = (part: Partial<Settings["defaults"]>) => change({ defaults: { ...defaults, ...part } });
  const [enter, setEnter] = usePref("enter");
  const [paste, setPaste] = usePref("paste");
  return (
    <>
      <div className="card">
        <Row wide title="Instructions" about="Told to the model at the start of every new chat: who you are, how you like to be answered.">
          <Area rows={6} value={defaults.system} onSave={(system) => set({ system })} placeholder="Keep answers short. I build apps and games on Windows." aria-label="Instructions" />
        </Row>
        <Row wide title="Reasoning" about="How much models reason before they answer. It can be changed in each chat.">
          <Picks value={defaults.effort || "auto"} options={["auto", "off", "low", "medium", "high", "max"].map((e) => [e, effortName(e)])} onPick={(effort) => set({ effort })} />
        </Row>
        <Row title="Temperature" about="0 is steady, 2 is wild. Empty leaves it to the model.">
          <Field
            value={defaults.temperature?.toString() ?? ""}
            placeholder="auto"
            aria-label="Temperature"
            onSave={(v) => {
              if (!v.trim()) set({ temperature: null });
              else if (Number(v) >= 0 && Number(v) <= 2) set({ temperature: Number(v) });
            }}
          />
        </Row>
        <Row title="Longest reply" about="In tokens. Empty is no limit.">
          <Field value={defaults.max_tokens?.toString() ?? ""} placeholder="no limit" aria-label="Longest reply" onSave={(v) => (!v.trim() || whole(v)) && set({ max_tokens: whole(v) || null })} />
        </Row>
      </div>
      <div className="card">
        <Row title="Enter sends" about="Off, Enter starts a new line and Ctrl+Enter sends.">
          <Switch label="Enter sends" on={enter === "on"} onChange={(on) => setEnter(on ? "on" : "off")} />
        </Row>
        <Row title="Long pastes become a file" about="Keeps the box readable when you paste a whole document into it.">
          <Switch label="Long pastes become a file" on={paste === "on"} onChange={(on) => setPaste(on ? "on" : "off")} />
        </Row>
      </div>
    </>
  );
}

function Models({ settings, models, change, onProblem }: { settings: Settings; models: Model[]; change: Change; onProblem: (why: string) => void }) {
  const tune = (id: string, part: Partial<Tuning>) => change({ tuning: { ...settings.tuning, [id]: { ...(settings.tuning[id] ?? UNTUNED), ...part } } });
  return (
    <>
      <div className="card">
        <Row wide title="Model folders" about="Every .gguf file in them is a model. Removing a folder here deletes nothing.">
          {settings.model_folders.map((folder) => (
            <div key={folder} className="row">
              <code>{folder}</code>
              <button onClick={() => change({ model_folders: settings.model_folders.filter((f) => f !== folder) })}>Remove</button>
            </div>
          ))}
          <button
            className="button"
            onClick={() =>
              api.pick().then(
                ({ path }) => void (path && !settings.model_folders.includes(path) && change({ model_folders: [...settings.model_folders, path] })),
                (e: Error) => onProblem(e.message),
              )
            }
          >
            + Add a folder
          </button>
        </Row>
      </div>
      <div className="card">
        <Row title="Chat memory" about="How many tokens a model remembers, unless it has its own setting below. More uses more of the graphics card.">
          <Field value={settings.context.toString()} aria-label="Chat memory in tokens" onSave={(v) => change({ context: Math.max(512, whole(v) ?? settings.context) })} />
        </Row>
        <Row wide title="Free the graphics card when idle" about="The model loads again by itself when you next say something.">
          <Picks
            value={String(settings.sleep_minutes)}
            options={[
              ["0", "Never"],
              ["5", "5 minutes"],
              ["15", "15 minutes"],
              ["60", "An hour"],
            ]}
            onPick={(v) => change({ sleep_minutes: Number(v) })}
          />
        </Row>
      </div>
      <h3>Each model</h3>
      {models.length === 0 && <p className="muted">No models found in those folders yet.</p>}
      {models.map((m) => {
        const t = settings.tuning[m.id] ?? UNTUNED;
        return (
          <details key={m.id} className="card">
            <summary>{m.name}</summary>
            <Row title="Chat memory" about="In tokens.">
              <Field value={t.context?.toString() ?? ""} placeholder={settings.context.toString()} aria-label={`Chat memory of ${m.name}`} onSave={(v) => (!v.trim() || whole(v)) && tune(m.id, { context: whole(v) || null })} />
            </Row>
            <Row title="Smaller chat memory" about="Halves what the memory takes on the graphics card, for a little less exactness.">
              <Switch label="Smaller chat memory" on={t.small_memory} onChange={(small_memory) => tune(m.id, { small_memory })} />
            </Row>
            <Row title="Layers on the graphics card" about="Empty puts on as many as fit.">
              <Field value={t.gpu_layers?.toString() ?? ""} placeholder="auto" aria-label={`Layers of ${m.name}`} onSave={(v) => (!v.trim() || whole(v) !== null) && tune(m.id, { gpu_layers: whole(v) })} />
            </Row>
            <Row wide title="Extra options" about="Any other llama-server option, as you would type it.">
              <Field value={t.extra} placeholder="--n-cpu-moe 20" aria-label={`Extra options of ${m.name}`} onSave={(v) => tune(m.id, { extra: v.trim() })} />
            </Row>
          </details>
        );
      })}
      <p className="muted">A change is used the next time you say something to that model. It is loaded again first.</p>
    </>
  );
}

function Places({ settings, change }: { settings: Settings; change: Change }) {
  const [adding, setAdding] = useState({ label: "", url: "", key: "" });
  return (
    <>
      <p className="lead">Another computer, or anything that speaks the OpenAI format, like Ollama. What you say to its models is sent there.</p>
      {settings.places.map((place) => (
        <div key={place.id} className="card">
          <Row title={place.label} about={<code>{place.base_url}</code>}>
            <button className="button" onClick={() => change({ places: settings.places.filter((p) => p.id !== place.id) })}>
              Remove
            </button>
          </Row>
        </div>
      ))}
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          change({ places: [...settings.places, { id: fresh(), label: adding.label.trim(), base_url: adding.url.trim(), api_key_env: adding.key.trim() }] }).then((ok) => ok && setAdding({ label: "", url: "", key: "" }));
        }}
      >
        <Row title="Name">
          <input required value={adding.label} onChange={(e) => setAdding({ ...adding, label: e.target.value })} placeholder="Blade" aria-label="Name" />
        </Row>
        <Row title="Address">
          <input required value={adding.url} onChange={(e) => setAdding({ ...adding, url: e.target.value })} placeholder="http://10.0.0.2:8080" aria-label="Address" />
        </Row>
        <Row title="Key variable" about="Only if it needs a key: the name of the environment variable that holds it, not the key itself.">
          <input value={adding.key} onChange={(e) => setAdding({ ...adding, key: e.target.value })} placeholder="optional" aria-label="Environment variable with its key" />
        </Row>
        <button className="button is-primary" type="submit">
          Add this place
        </button>
      </form>
    </>
  );
}

function Talking({ settings, overview, change }: { settings: Settings; overview: Overview | null; change: Change }) {
  const [mic, setMic] = usePref("mic");
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const look = () => void navigator.mediaDevices?.enumerateDevices().then((all) => setMics(all.filter((d) => d.kind === "audioinput" && d.deviceId && !["default", "communications"].includes(d.deviceId))));
    look();
    navigator.mediaDevices?.addEventListener("devicechange", look);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", look);
  }, []);
  const speech = overview?.speech;
  return (
    <>
      <p className="lead">The microphone by Send writes down what you say. Your voice stays on this PC, and nothing is heard until you press it. Only the words go to the model, when you send them.</p>
      {speech && !speech.installed && (
        <div className="card">
          <Row wide title="The speech files are not here yet" about={<>They go in <code>{speech.folder}</code></>}>
            <p>
              <code>model</code> takes what is in <code>sherpa-onnx-nemotron-speech-streaming-en-0.6b-560ms-int8-2026-04-25.tar.bz2</code>, and <code>runner</code> takes the .dll files in the lib folder of <code>sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-no-tts.tar.bz2</code>. Both are on the k2-fsa/sherpa-onnx releases page on GitHub.
            </p>
          </Row>
        </div>
      )}
      <div className="card">
        <Row title="Microphone" about={mics.length ? undefined : "The others are listed once you have used the button."}>
          <select value={mics.some((m) => m.deviceId === mic) ? mic : ""} onChange={(e) => setMic(e.target.value)} aria-label="Microphone">
            <option value="">The one Windows uses</option>
            {mics.map((m, n) => (
              <option key={m.deviceId} value={m.deviceId}>
                {m.label || `Microphone ${n + 1}`}
              </option>
            ))}
          </select>
        </Row>
        <Row title="Keep it loaded" about="Off, it loads when you press the button and is let go after five minutes without use. On, it takes about a gigabyte of memory for as long as the app is open.">
          <Switch label="Keep it loaded" on={settings.speech_keep} onChange={(speech_keep) => change({ speech_keep })} />
        </Row>
      </div>
      <p className="muted">It understands English.</p>
    </>
  );
}

function Prompts({ settings, change }: { settings: Settings; change: Change }) {
  const set = (id: string, part: { name?: string; text?: string }) => change({ prompts: settings.prompts.map((p) => (p.id === id ? { ...p, ...part } : p)) });
  return (
    <>
      <p className="lead">Words you use often. They are under the + where you type.</p>
      {settings.prompts.map((p) => (
        <div key={p.id} className="card">
          <Row title="Name">
            <Field value={p.name} aria-label="Name of the prompt" onSave={(name) => name.trim() && set(p.id, { name: name.trim() })} />
          </Row>
          <Row wide title="Words">
            <Area rows={4} value={p.text} aria-label="Words of the prompt" onSave={(text) => set(p.id, { text })} />
          </Row>
          <button className="button" onClick={() => change({ prompts: settings.prompts.filter((q) => q.id !== p.id) })}>
            Remove
          </button>
        </div>
      ))}
      <button className="button" onClick={() => change({ prompts: [...settings.prompts, { id: fresh(), name: "New prompt", text: "" }] })}>
        + New prompt
      </button>
    </>
  );
}

function Look() {
  const [accent, setAccent] = useAccent();
  const [how, setHow] = useState(drift);
  const [backdrop, setBackdrop] = usePref("backdrop");
  const [motion, setMotion] = usePref("motion");
  const [startup, setStartup] = usePref("startup");
  const [glass, setGlass] = usePref("window");
  const [zoom, setZoom] = usePref("zoom");
  const tune = (part: Parameters<typeof setDrift>[0]) => {
    setDrift(part);
    setHow(drift());
  };
  return (
    <>
      <div className="card">
        <Row wide title="Colour">
          <div className="gems">
            {ACCENTS.map((option) => (
              <button key={option.id} className={accent.id === option.id ? "is-on" : ""} aria-pressed={accent.id === option.id} onClick={() => setAccent(option.id)}>
                <Logo size={28} accent={option} />
                {option.name}
              </button>
            ))}
          </div>
        </Row>
        {accent.cycle && (
          <Row wide title="How Opal drifts" about="Its speed, and the colours it goes through. It needs at least two.">
            <div className="slide">
              <span>Slow</span>
              <input
                type="range"
                min={DRIFT_SECONDS.fastest}
                max={DRIFT_SECONDS.slowest}
                value={DRIFT_SECONDS.fastest + DRIFT_SECONDS.slowest - how.seconds}
                onChange={(e) => tune({ seconds: DRIFT_SECONDS.fastest + DRIFT_SECONDS.slowest - Number(e.target.value) })}
                aria-label="Speed"
              />
              <span>Fast</span>
            </div>
            <div className="picks">
              {ACCENTS.filter((option) => !option.cycle).map((option) => {
                const on = how.stops.includes(option.id);
                return (
                  <button key={option.id} className={on ? "is-on" : ""} aria-pressed={on} disabled={on && how.stops.length <= 2} onClick={() => tune({ stops: on ? how.stops.filter((id) => id !== option.id) : [...how.stops, option.id] })}>
                    {option.name}
                  </button>
                );
              })}
            </div>
          </Row>
        )}
      </div>
      <div className="card">
        <Row title="Logo behind the chat">
          <Switch label="Logo behind the chat" on={backdrop === "on"} onChange={(on) => setBackdrop(on ? "on" : "off")} />
        </Row>
        <Row title="Movement" about="Off, the logo holds still and nothing pulses.">
          <Switch label="Movement" on={motion !== "calm"} onChange={(on) => setMotion(on ? "full" : "calm")} />
        </Row>
        <Row title="Startup animation" about={motion === "calm" ? "Needs Movement to be on." : "The logo grows out of nothing when the app opens. A click or a key skips it."}>
          <Switch label="Startup animation" on={startup === "on"} onChange={(on) => setStartup(on ? "on" : "off")} />
        </Row>
        <Row title="Glass window" about="Lets your desktop show through.">
          <Switch label="Glass window" on={glass === "glass"} onChange={(on) => setGlass(on ? "glass" : "solid")} />
        </Row>
        <Row wide title="Size of everything">
          <Picks value={zoom} options={["80", "90", "100", "110", "125", "150"].map((z) => [z, `${z}%`])} onPick={setZoom} />
        </Row>
      </div>
    </>
  );
}

function Keys() {
  const keys = [
    ["New chat", "Ctrl N"],
    ["Search chats", "Ctrl K"],
    ["Settings", "Ctrl ,"],
    ["Show or hide the chat list", "Ctrl B"],
    ["Talk, or stop listening", "Ctrl M"],
    ["Stop the reply", "Esc"],
    ["New line", "Shift Enter"],
  ];
  return (
    <div className="card">
      {keys.map(([what, key]) => (
        <Row key={what} title={what}>
          <span className="keys">
            {key.split(" ").map((k) => (
              <kbd key={k}>{k}</kbd>
            ))}
          </span>
        </Row>
      ))}
    </div>
  );
}

function About({ settings, overview, change, onProblem }: { settings: Settings; overview: Overview | null; change: Change; onProblem: (why: string) => void }) {
  const [log, setLog] = useState<string[] | null>(null);
  return (
    <>
      <div className="card">
        <Row wide title="Engine" about={overview?.installed ? <code>{overview.installed}</code> : "llama.cpp was not found."}>
          <Field value={settings.engine_path} placeholder="Another llama-server to use instead (optional)" aria-label="Another engine" onSave={(v) => change({ engine_path: v.trim().replace(/^"|"$/g, "") })} />
        </Row>
        <Row title="What the engine says" about="Its own notes about the model it last loaded. Useful when something goes wrong.">
          <button className="button" onClick={() => (log ? setLog(null) : api.log().then(setLog, (e: Error) => onProblem(e.message)))}>
            {log ? "Hide" : "Show"}
          </button>
        </Row>
        {log && <pre className="log">{log.length ? log.join("\n") : "Nothing yet."}</pre>}
      </div>
      <div className="card">
        <Row title="Your files" about={<>Chats, settings and the engine are kept in <code>{overview?.home}</code></>}>
          <button className="button" onClick={() => api.openFolder().catch((e: Error) => onProblem(e.message))}>
            Open folder
          </button>
        </Row>
      </div>
    </>
  );
}
