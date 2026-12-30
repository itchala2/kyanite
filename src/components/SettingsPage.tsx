import { type ReactNode, useEffect, useRef, useState } from "react";
import { UpdateSettings } from "./Updates";
import { EngineSetup, EngineVersion } from "./EngineSetup";
import { ACCENTS, drift, DRIFT_SECONDS, setDrift, useAccent } from "../lib/accent";
import { api, HERE, type Lora, type Model, type Overview, type Place, type Preset, type ServerState, type Settings, type Shelf, type Tuning, usable } from "../lib/api";
import { usePref } from "../lib/prefs";
import { THINKING } from "../lib/shapes";
import { MODES } from "../lib/work";
import type { ListActions } from "./ChatList";
import { effortName } from "./Effort";
import { Advanced, Area, Field, Picks, Row, Switch, whole } from "./Fields";
import { Icon } from "./Icons";
import { Engines } from "./Engines";
import { Speed } from "./Speed";
import { LoadedModel, Loras } from "./LoadedModel";
import { Logo } from "./Logo";
import { RawModel } from "./RawModel";
import { ShareSettings } from "./ShareSettings";
import { SkillSettings } from "./SkillSettings";
import { StorageSettings } from "./StorageSettings";
import { ThinkingIcon } from "./ThinkingIcon";
import { ToolSettings } from "./ToolSettings";

export type Tab = "look" | "keys" | "chats" | "presets" | "prompts" | "speech" | "tools" | "skills" | "work" | "prism" | "explore" | "models" | "defaults" | "places" | "api" | "about" | "storage" | "update";
/** The words beside each name are what searching finds it by. */
const GROUPS: { name: string; tabs: { id: Tab; name: string; words: string }[] }[] = [
  {
    name: "App",
    tabs: [
      { id: "look", name: "Appearance", words: "colour color opal theme logo thinking icon shape startup update animation motion glass solid size zoom close system tray background running keep quit" },
      { id: "keys", name: "Shortcuts", words: "keyboard keys" },
    ],
  },
  {
    name: "Chat",
    tabs: [
      { id: "chats", name: "New chats", words: "instructions system prompt reasoning effort thinking temperature reply limit enter send paste default" },
      { id: "presets", name: "Presets", words: "setup switch model instructions tools profile" },
      { id: "prompts", name: "Saved prompts", words: "text reuse template" },
      { id: "speech", name: "Talking", words: "speech voice microphone mic dictate listen audio whisper model language" },
    ],
  },
  {
    name: "Abilities",
    tabs: [
      { id: "tools", name: "Tools", words: "mcp server plugin connector web search allow ask permission command key" },
      { id: "skills", name: "Skills", words: "skill.md instructions claude codex chatgpt gemini slash import copy" },
      { id: "work", name: "Working in folders", words: "agent agentic files folder project code edit run command terminal undo permission ask turns" },
      { id: "prism", name: "Kyanite Prism", words: "feed agents show connect" },
    ],
  },
  {
    name: "Models",
    tabs: [
      { id: "explore", name: "Explore", words: "find search get new download hugging face huggingface gguf models" },
      { id: "models", name: "My models", words: "folder gguf memory context graphics card gpu vram ram layers loaded unload lora add-on options speed faster expert cache moe guess ahead speculative" },
      { id: "defaults", name: "Model defaults", words: "chat memory context condense compact summary full sleep idle free graphics card" },
      { id: "places", name: "Other places", words: "remote server address key api blade linux computer ollama cloud provider" },
      { id: "api", name: "Local model API", words: "server openai anthropic port key cors network log share programs" },
    ],
  },
  {
    name: "System",
    tabs: [
      { id: "about", name: "Engine", words: "add your own strata vllm tabbyapi llama.cpp version update newest go back downgrade log problem about download nvidia cuda vulkan amd intel" },
      { id: "storage", name: "Storage", words: "archive archived chats delete export save files folder data size room undo" },
      { id: "update", name: "Updates", words: "version new newest check update upgrade github release" },
    ],
  },
];
const UNTUNED: Tuning = { expert_cache: false, guess: false, helper: "", context: null, gpu_layers: null, small_memory: false, extra: "", loras: [] };
const fresh = () => `p-${Date.now().toString(36)}`;

/** The list of settings, in the sidebar's place. Its way back and its search stay put while the rest scrolls. */
export function SettingsNav({ tab, prism, coming, onTab, onClose }: { tab: Tab; prism: boolean; /** How far a download is, from 0 to 1. */ coming: number | null; onTab: (tab: Tab) => void; onClose: () => void }) {
  const [find, setFind] = useState("");
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  // Kyanite Prism is not out yet, so only somebody who has it open sees its page.
  const matching = (text: string) => {
    const words = text.trim().toLowerCase();
    return GROUPS.map((g) => ({ ...g, tabs: g.tabs.filter((t) => (t.id !== "prism" || prism) && (!words || t.name.toLowerCase().includes(words) || t.words.includes(words))) })).filter((g) => g.tabs.length);
  };
  const groups = matching(find);
  const look = (text: string) => {
    setFind(text);
    const tabs = matching(text).flatMap((g) => g.tabs.map((t) => t.id));
    // Explore asks Hugging Face, so it only opens when it is pressed.
    const first = tabs.find((t) => t !== "explore");
    if (first && !tabs.includes(tab)) onTab(first);
  };
  return (
    <nav className="sidebar settings-nav" aria-label="Settings">
      <button className="settings-back" onClick={onClose}>
        <i>←</i> Back
      </button>
      <input value={find} onChange={(e) => look(e.target.value)} placeholder="Search settings" aria-label="Search settings" />
      <div className="settings-list">
        {groups.map((g) => (
          <div key={g.name} role="group" aria-label={g.name}>
            <h3>{g.name}</h3>
            {g.tabs.map((t) => (
              <button key={t.id} className={t.id === tab ? "is-on" : ""} aria-current={t.id === tab} onClick={() => onTab(t.id)}>
                <Icon of={t.id} />
                {t.name}
                {t.id === "explore" && coming !== null && <small>↓ {Math.floor(coming * 100)}%</small>}
              </button>
            ))}
          </div>
        ))}
        {!groups.length && <p className="muted">Nothing by that name.</p>}
      </div>
    </nav>
  );
}

export function SettingsPage({
  settings,
  models,
  loras,
  shelves,
  servers,
  overview,
  tab,
  onChange,
  act,
  onSkills,
  onLines,
  onFind,
  onModels,
  waiting,
}: {
  settings: Settings | null;
  models: Model[];
  loras: Lora[];
  shelves: Shelf[];
  servers: Record<string, ServerState>;
  overview: Overview | null;
  tab: Exclude<Tab, "explore">;
  /** Says what was wrong, or null when it was kept. */
  onChange: (part: Partial<Settings>) => Promise<string | null>;
  /** What can be done to a chat. */
  act: ListActions;
  onSkills: () => void;
  onLines: () => void;
  /** Looks again at which models there are. */
  onModels: () => Promise<void>;
  /** Opens Explore. */
  onFind: (words?: string) => void;
  /** A reply is being written, which an update waits for. */
  waiting: boolean;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  // What went wrong in one section has no place over another.
  useEffect(() => setProblem(null), [tab]);
  const change = (part: Partial<Settings>) => onChange(part).then((why) => (setProblem(why), why === null));
  const at = tab === "prism" && !overview?.prism ? "chats" : tab;
  const here = models.filter((m) => m.place === HERE);
  const can = usable(models);
  const page: Record<Exclude<Tab, "explore">, () => ReactNode> = {
    chats: () => <NewChats settings={settings!} change={change} />,
    presets: () => <PresetList settings={settings!} models={can} servers={settings!.servers} shelves={shelves} change={change} />,
    models: () => <Models onFind={onFind} settings={settings!} overview={overview} models={here} loras={loras} change={change} onProblem={setProblem} />,
    defaults: () => <Defaults settings={settings!} change={change} />,
    tools: () => <ToolSettings settings={settings!} states={servers} change={change} />,
    skills: () => <SkillSettings settings={settings!} shelves={shelves} change={change} onChanged={onSkills} onProblem={setProblem} />,
    work: () => <Working settings={settings!} change={change} />,
    prism: () => <Prism settings={settings!} open={!!overview?.prism} change={change} />,
    api: () => <ShareSettings settings={settings!} change={change} onProblem={setProblem} />,
    storage: () => <StorageSettings home={overview?.home ?? ""} act={act} onLines={onLines} onProblem={setProblem} />,
    update: () => <UpdateSettings settings={settings!} update={overview?.update} waiting={waiting} change={change} onProblem={setProblem} />,
    places: () => <Places settings={settings!} change={change} onModels={onModels} />,
    prompts: () => <Prompts settings={settings!} change={change} />,
    look: () => <Look settings={settings!} change={change} />,
    speech: () => <Talking settings={settings!} overview={overview} change={change} onProblem={setProblem} />,
    keys: () => <Keys />,
    about: () => (
      <>
        <About settings={settings!} overview={overview} change={change} onProblem={setProblem} />
        <Engines settings={settings!} overview={overview} change={change} onModels={onModels} />
      </>
    ),
  };
  return (
    <div className="settings-body" key={at}>
      {problem && <p className="banner is-bad">{problem}</p>}
      <h2>{GROUPS.flatMap((g) => g.tabs).find((t) => t.id === at)!.name}</h2>
      {settings && page[at]()}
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

function Defaults({ settings, change }: { settings: Settings; change: Change }) {
  return (
    <>
      <div className="card">
        <Row title="Chat memory" about="How many tokens a model remembers, unless it has its own setting below. More uses more of the graphics card.">
          <Field value={settings.context.toString()} aria-label="Chat memory in tokens" onSave={(v) => change({ context: Math.max(512, whole(v) ?? settings.context) })} />
        </Row>
        <Row title="Condense long chats" about="When a model's memory is nearly full, it sums up the older part of the chat and remembers that instead, so you can keep going. You still see everything.">
          <Switch label="Condense long chats" on={settings.condense} onChange={(condense) => change({ condense })} />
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
    </>
  );
}

function PresetList({ settings, models, servers, shelves, change }: { settings: Settings; models: Model[]; servers: Settings["servers"]; shelves: Shelf[]; change: Change }) {
  const set = (id: string, part: Partial<Preset>) => change({ presets: settings.presets.map((p) => (p.id === id ? { ...p, ...part } : p)) });
  const names = (ids: string[], from: { id: string; name: string }[]) => ids.map((id) => from.find((f) => f.id === id)?.name).filter(Boolean).join(", ");
  return (
    <>
      <p className="lead">A preset keeps a model, instructions, tools, skills, reasoning and the finer controls together. Set up a chat the way you like, then save it under Presets at the top of the chat.</p>
      {settings.presets.map((p) => (
        <details key={p.id} className="card">
          <summary>{p.name}</summary>
          <Row title="Name">
            <Field value={p.name} aria-label="Name of the preset" onSave={(name) => name.trim() && set(p.id, { name: name.trim() })} />
          </Row>
          <Row title="Model">
            <select value={p.model ?? ""} onChange={(e) => set(p.id, { model: e.target.value || null })} aria-label={`Model of ${p.name}`}>
              <option value="">Leave as it is</option>
              {p.model && !models.some((m) => `${m.place}::${m.id}` === p.model) && <option value={p.model}>Not here now</option>}
              {models.map((m) => (
                <option key={`${m.place}::${m.id}`} value={`${m.place}::${m.id}`}>
                  {m.name}
                </option>
              ))}
            </select>
          </Row>
          <Row wide title="Instructions">
            <Area rows={4} value={p.system} aria-label={`Instructions of ${p.name}`} onSave={(system) => set(p.id, { system })} />
          </Row>
          <Row title="Also" about={[`Reasoning: ${effortName(p.effort)}`, p.temperature !== null && `temperature ${p.temperature}`, p.tools.length > 0 && `tools: ${names(p.tools, servers)}`, p.skills.length > 0 && `skills: ${names(p.skills, shelves.flatMap((s) => s.skills))}`].filter(Boolean).join(" · ")} />
          <button className="button" onClick={() => change({ presets: settings.presets.filter((q) => q.id !== p.id) })}>
            Remove
          </button>
        </details>
      ))}
      {!settings.presets.length && <p className="muted">None yet.</p>}
    </>
  );
}

function Working({ settings, change }: { settings: Settings; change: Change }) {
  const { work } = settings;
  const set = (part: Partial<Settings["work"]>) => change({ work: { ...work, ...part } });
  return (
    <>
      <p className="lead">Give a chat a folder, with Folder under where you type, and the model can work in it: read and change files, run commands, see what goes wrong and fix it. Each change shows in the chat and can be undone there.</p>
      <div className="card">
        <Row wide title="How freely" about="What a chat starts with when you give it a folder. It can be changed in each chat.">
          <Picks value={work.mode} options={MODES.map((m) => [m.id, m.name])} onPick={(mode) => set({ mode })} />
          <p>{MODES.find((m) => m.id === work.mode)?.about}</p>
        </Row>
      </div>
      {work.recent.length > 0 && (
        <div className="card">
          <Row wide title="Folders used before" about="Taking one off this list does nothing to the folder.">
            {work.recent.map((folder) => (
              <div key={folder} className="row">
                <code>{folder}</code>
                <button onClick={() => set({ recent: work.recent.filter((f) => f !== folder) })}>Remove</button>
              </div>
            ))}
          </Row>
        </div>
      )}
      <Advanced>
        <Row title="Turns in a row" about="After using tools this many times without finishing, the model stops and waits for you.">
          <Field value={String(work.turns)} aria-label="Turns in a row" onSave={(v) => whole(v) && set({ turns: whole(v)! })} />
        </Row>
        <Row title="Time for a command" about="In seconds. After that it is ended, unless the model asked for longer or left it running on purpose.">
          <Field value={String(work.patience)} aria-label="Time for a command" onSave={(v) => whole(v) && set({ patience: whole(v)! })} />
        </Row>
      </Advanced>
      <p className="muted">File tools cannot leave the folder. A command can do whatever you can do on this PC, which is why it asks. What a command changes is kept for undoing too, except in folders like node_modules, for files over 5 MB, and for what a command left running changes later.</p>
    </>
  );
}

function Prism({ settings, open, change }: { settings: Settings; open: boolean; change: Change }) {
  return (
    <div className="card">
      <Row title="Show my chats in Kyanite Prism" about={`While Kyanite Prism is open on this PC, it sees what you ask, which tools are used and the answers. Not the reasoning. It is ${open ? "open" : "not open"} now.`}>
        <Switch label="Show my chats in Kyanite Prism" on={settings.kyanite} onChange={(on) => change({ kyanite: on })} />
      </Row>
    </div>
  );
}

function Models({ onFind, settings, overview, models, loras, change, onProblem }: { onFind: (words?: string) => void; settings: Settings; overview: Overview | null; models: Model[]; loras: Lora[]; change: Change; onProblem: (why: string) => void }) {
  const tune = (id: string, part: Partial<Tuning>) => change({ tuning: { ...settings.tuning, [id]: { ...(settings.tuning[id] ?? UNTUNED), ...part } } });
  return (
    <>
      <LoadedModel overview={overview} models={models} places={settings.places} onProblem={onProblem} />
      <div className="card">
        <Row wide title="Model folders" about="Every .gguf file in them is a model. Safetensors models show up too, but can't be run yet. Removing a folder here deletes nothing.">
          {settings.model_folders.map((folder) => (
            <div key={folder} className="row">
              <code>{folder}</code>
              <button onClick={() => change({ model_folders: settings.model_folders.filter((f) => f !== folder) })}>Remove</button>
            </div>
          ))}
          <button
            className="button"
            onClick={() =>
              api.pick("Choose a folder with models in it").then(
                ({ path }) => void (path && !settings.model_folders.includes(path) && change({ model_folders: [...settings.model_folders, path] })),
                (e: Error) => onProblem(e.message),
              )
            }
          >
            + Add a folder
          </button>
          <button className="button" onClick={() => onFind()}>
            Find new models
          </button>
        </Row>
      </div>
      <h3>Each model</h3>
      {models.length === 0 && <p className="muted">No models found in those folders yet.</p>}
      {usable(models).map((m) => {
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
            <Speed model={m} tuning={t} misfit={overview?.engine.model === m.id ? overview.engine.misfit : null} downloads={overview?.downloads ?? []} onChange={(part) => tune(m.id, part)} onProblem={onProblem} />
            <Loras model={m} loras={loras} chosen={t.loras} onChange={(chosen) => tune(m.id, { loras: chosen })} />
            <details className="tool-more">
              <summary>Advanced</summary>
              <Row title="Layers on the graphics card" about="Empty puts on as many as fit.">
                <Field value={t.gpu_layers?.toString() ?? ""} placeholder="auto" aria-label={`Layers of ${m.name}`} onSave={(v) => (!v.trim() || whole(v) !== null) && tune(m.id, { gpu_layers: whole(v) })} />
              </Row>
              <Row wide title="Extra options" about="Any other llama-server option, as you would type it.">
                <Field value={t.extra} placeholder="--n-cpu-moe 20" aria-label={`Extra options of ${m.name}`} onSave={(v) => tune(m.id, { extra: v.trim() })} />
              </Row>
            </details>
          </details>
        );
      })}
      {models
        .filter((m) => m.raw)
        .map((m) => (
          <details key={m.id} className="card">
            <summary>
              {m.name} <small className="muted">needs a GGUF version</small>
            </summary>
            <div className="raw-model">
              <RawModel model={m} onFind={onFind} />
            </div>
          </details>
        ))}
      <p className="muted">A change here is used the next time you say something to that model. It is loaded again first.</p>
    </>
  );
}

/** One of them, with whether it can be used right now. */
function OnePlace({ place, change, onModels, onRemove }: { place: Place; change: (now: Place) => Promise<boolean>; onModels: () => Promise<void>; onRemove: () => void }) {
  const [stands, setStands] = useState<{ ok: boolean; says: string } | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let gone = false;
    setStands(null);
    api.placeCheck(place.id).then(
      ({ models }) => !gone && setStands({ ok: true, says: models === 1 ? "Ready, with 1 model." : `Ready, with ${models} models.` }),
      (why: Error) => !gone && setStands({ ok: false, says: why.message }),
    );
    return () => {
      gone = true;
    };
  }, [place.id, place.base_url, place.key, turn]);
  const keep = async () => {
    try {
      await api.placeKey(place.id, key!.trim());
    } catch (why) {
      return setStands({ ok: false, says: (why as Error).message });
    }
    // The other way to give a key would go first.
    if (!place.key || place.api_key_env) await change({ ...place, key: true, api_key_env: "" });
    setKey(null);
    setTurn((n) => n + 1);
    void onModels();
  };
  return (
    <div className="card">
      <Row title={place.label} about={<><code>{place.base_url}</code> <span className={stands && !stands.ok ? "is-bad" : ""}>{stands?.says ?? "Looking"}</span></>}>
        <div className="setup-row">
          <button className="button" onClick={() => setKey(key === null ? "" : null)}>
            {place.key || place.api_key_env ? "Change key" : "Add a key"}
          </button>
          <button className="button" onClick={onRemove}>
            Remove
          </button>
        </div>
      </Row>
      {key !== null && (
        <form
          className="setup-row"
          onSubmit={(e) => {
            e.preventDefault();
            void keep();
          }}
        >
          <input required autoFocus type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste the key here" aria-label={`Key for ${place.label}`} />
          <button className="button is-primary" type="submit">
            Save
          </button>
        </form>
      )}
    </div>
  );
}

const NO_PLACE = { label: "", url: "", key: "", variable: "" };

function Places({ settings, change, onModels }: { settings: Settings; change: Change; onModels: () => Promise<void> }) {
  const [adding, setAdding] = useState(NO_PLACE);
  const [bad, setBad] = useState<string | null>(null);
  const add = async () => {
    setBad(null);
    const id = fresh();
    const key = adding.key.trim();
    try {
      if (key) await api.placeKey(id, key);
    } catch (why) {
      return setBad((why as Error).message);
    }
    const place: Place = { id, label: adding.label.trim(), base_url: adding.url.trim(), api_key_env: adding.variable.trim(), key: !!key, engine: false, command: "" };
    if (await change({ places: [...settings.places, place] })) setAdding(NO_PLACE);
    else if (key) void api.placeKey(id, "").catch(() => {});
  };
  return (
    <>
      <p className="lead">Another computer, or an online service you have a key for. Anything that speaks the OpenAI format works, like Ollama. What you say to its models is sent there, and a service charges you for it itself.</p>
      {settings.places.filter((p) => !p.engine).map((place) => (
        <OnePlace
          key={place.id}
          place={place}
          onModels={onModels}
          change={(now) => change({ places: settings.places.map((p) => (p.id === now.id ? now : p)) })}
          onRemove={() => void change({ places: settings.places.filter((p) => p.id !== place.id) })}
        />
      ))}
      <form
        className="card"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <Row title="Name">
          <input required value={adding.label} onChange={(e) => setAdding({ ...adding, label: e.target.value })} placeholder="Blade" aria-label="Name" />
        </Row>
        <Row title="Address">
          <input required value={adding.url} onChange={(e) => setAdding({ ...adding, url: e.target.value })} placeholder="http://10.0.0.2:8080" aria-label="Address" />
        </Row>
        <Row title="Key" about="Only if it needs one. It is kept in Windows' own store for passwords, and sent only to this address.">
          <input type="password" autoComplete="off" value={adding.key} disabled={!!adding.variable} onChange={(e) => setAdding({ ...adding, key: e.target.value })} placeholder="optional" aria-label="Key" />
        </Row>
        <details className="tool-more">
          <summary>Advanced</summary>
          <Row title="Key variable" about="In place of the key: the name of an environment variable that holds it.">
            <input value={adding.variable} disabled={!!adding.key} onChange={(e) => setAdding({ ...adding, variable: e.target.value })} placeholder="optional" aria-label="Environment variable with its key" />
          </Row>
        </details>
        {bad && <p className="muted is-bad">{bad}</p>}
        <button className="button is-primary" type="submit">
          Add this place
        </button>
      </form>
    </>
  );
}

function Talking({ settings, overview, change, onProblem }: { settings: Settings; overview: Overview | null; change: Change; onProblem: (why: string) => void }) {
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
        <p className="banner is-bad">{speech.problem}</p>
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
      <div className="card">
        <Row wide title="Speech model" about={settings.speech_model ? <code>{settings.speech_model}</code> : "The one that comes with Kyanite: NVIDIA Nemotron. It understands English, and writes along while you speak."}>
          <div className="setup-row">
            <button className="button" onClick={() => api.pick("Choose the folder of a speech model").then(({ path }) => void (path && change({ speech_model: path })), (e: Error) => onProblem(e.message))}>
              Use my own…
            </button>
            {settings.speech_model && (
              <button className="button" onClick={() => change({ speech_model: "" })}>
                Use Kyanite's
              </button>
            )}
          </div>
          {settings.speech_model && speech?.installed && <p className="muted">{speech.live ? "This one writes along while you speak." : "This one writes when you stop, not while you speak."}</p>}
          <p className="muted">
            Choose the unpacked folder of a model made for sherpa-onnx. Whisper, Parakeet and Zipformer ones work, in many languages. They are on the k2-fsa/sherpa-onnx releases page on GitHub, under asr-models. Whisper files for other apps (.bin, .gguf, .pt) do not work.
          </p>
        </Row>
      </div>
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

/** The shapes to choose from. They only move while they can be seen. */
function Shapes({ picked, onPick }: { picked: string; onPick: (id: string) => void }) {
  const [seen, setSeen] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const watch = new IntersectionObserver(([at]) => setSeen(at.isIntersecting));
    watch.observe(grid.current!);
    return () => watch.disconnect();
  }, []);
  return (
    <div className="gems shapes" ref={grid}>
      {THINKING.map(([id, name]) => (
        <button key={id} className={id === picked ? "is-on" : ""} aria-pressed={id === picked} onClick={() => onPick(id)}>
          <span>{seen && <ThinkingIcon shape={id} size={56} first />}</span>
          {name}
        </button>
      ))}
    </div>
  );
}

function Look({ settings, change }: { settings: Settings; change: Change }) {
  const [accent, setAccent] = useAccent();
  const [how, setHow] = useState(drift);
  const [backdrop, setBackdrop] = usePref("backdrop");
  const [motion, setMotion] = usePref("motion");
  const [startup, setStartup] = usePref("startup");
  const [updating, setUpdating] = usePref("updating");
  const [thinks, setThinks] = usePref("thinking");
  const [shape, setShape] = usePref("thinkingShape");
  const [iconSize, setIconSize] = usePref("thinkingSize");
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
        <Row title="Thinking icon" about="A moving shape next to the word Thinking.">
          <Switch label="Thinking icon" on={thinks === "on"} onChange={(on) => setThinks(on ? "on" : "off")} />
        </Row>
        {thinks === "on" && (
          <details className="tool-more">
            <summary>Advanced icon settings</summary>
            <Row title="Size">
              <select value={iconSize} onChange={(e) => setIconSize(e.target.value)} aria-label="Size of the thinking icon">
                <option value="16">Small</option>
                <option value="20">Medium</option>
                <option value="26">Large</option>
              </select>
            </Row>
            <Shapes picked={shape} onPick={setShape} />
          </details>
        )}
        <Row title="Startup animation" about={motion === "calm" ? "Needs Movement to be on." : "The logo grows out of nothing when the app opens. A click or a key skips it."}>
          <Switch label="Startup animation" on={startup === "on"} onChange={(on) => setStartup(on ? "on" : "off")} />
        </Row>
        <Row title="Update animation" about={motion === "calm" ? "Needs Movement to be on." : "The window turns into code while Kyanite updates. Off, you get a small window with a progress bar."}>
          <Switch label="Update animation" on={updating === "on"} onChange={(on) => setUpdating(on ? "on" : "off")} />
        </Row>
        <Row title="Glass window" about="Lets your desktop show through.">
          <Switch label="Glass window" on={glass === "glass"} onChange={(on) => setGlass(on ? "glass" : "solid")} />
        </Row>
        <Row title="Keep running when I close the window" about="Kyanite stays in the system tray with its model loaded. Click its icon to open it, or right-click it to quit.">
          <Switch label="Keep running when I close the window" on={settings.keep_running} onChange={(on) => change({ keep_running: on })} />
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
        {overview && !settings.engine_path && <EngineVersion overview={overview} onProblem={onProblem} />}
        {overview && !settings.engine_path && !overview.setup.kind && (
          <Row wide title="Get another kind" about="All of them are llama.cpp, for different graphics cards.">
            <EngineSetup overview={overview} settings onProblem={onProblem} />
          </Row>
        )}
        <Row title="What the engine says" about="Its own notes about the model it last loaded. Useful when something goes wrong.">
          <button className="button" onClick={() => (log ? setLog(null) : api.log().then(setLog, (e: Error) => onProblem(e.message)))}>
            {log ? "Hide" : "Show"}
          </button>
        </Row>
        {log && <pre className="log">{log.length ? log.join("\n") : "Nothing yet."}</pre>}
      </div>
    </>
  );
}
