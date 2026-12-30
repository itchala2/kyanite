import { useState } from "react";
import { api, type Overview, type Place, type Settings } from "../lib/api";
import { Field, Row } from "./Fields";
import type { Change } from "./SettingsPage";

const NOTHING = { label: "", command: "", url: "" };

/** Whether what is said to this address leaves the PC. */
function away(url: string) {
  try {
    return !["localhost", "127.0.0.1", "[::1]", "0.0.0.0"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}
const about = (url: string, command: string) => (away(url) ? "Not on this PC. Chats with its models are sent there." : command.trim() ? "Leave empty to find it automatically." : "Where it answers.");

/** Engines you add yourself: anything that speaks the OpenAI format. */
export function Engines({ settings, overview, change, onModels }: { settings: Settings; overview: Overview | null; change: Change; onModels: () => Promise<void> }) {
  const [adding, setAdding] = useState(NOTHING);
  const [testing, setTesting] = useState<string | null>(null);
  const [said, setSaid] = useState<Record<string, { good: boolean; text: string }>>({});
  const engines = settings.places.filter((p) => p.engine);
  const tell = (id: string, good: boolean, text: string) => setSaid((now) => ({ ...now, [id]: { good, text } }));
  const test = async (id: string) => {
    setTesting(id);
    setSaid(({ [id]: _, ...rest }) => rest);
    try {
      const { models, address } = await api.testEngine(id);
      tell(id, true, `Works. ${models.length} model${models.length === 1 ? "" : "s"} at ${address}`);
    } catch (e) {
      tell(id, false, (e as Error).message);
    }
    setTesting(null);
    void onModels();
  };
  const add = async () => {
    const id = `e-${Date.now().toString(36)}`;
    const engine: Place = { id, label: adding.label.trim(), base_url: adding.url.trim(), api_key_env: "", key: false, engine: true, command: adding.command.trim() };
    if (!(await change({ places: [...settings.places, engine] }))) return;
    setAdding(NOTHING);
    void test(id);
  };
  return (
    <>
      <h3>Your own engines</h3>
      <p className="lead">Any engine that speaks the OpenAI format. Kyanite starts it when you use one of its models. Engines you add yourself might need extra setup.</p>
      {engines.map((e) => (
        <Engine
          key={e.id}
          engine={e}
          stage={overview?.other.id === e.id ? overview.other.stage : "idle"}
          testing={testing === e.id}
          busy={testing !== null}
          said={said[e.id]}
          onTest={() => void test(e.id)}
          onChange={(part) => change({ places: settings.places.map((p) => (p.id === e.id ? { ...p, ...part } : p)) })}
          onRemove={() => change({ places: settings.places.filter((p) => p.id !== e.id) })}
          onProblem={(why) => tell(e.id, false, why)}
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
          <input required value={adding.label} onChange={(e) => setAdding({ ...adding, label: e.target.value })} placeholder="My engine" aria-label="Name of the engine" />
        </Row>
        <Row wide title="Command" about="What starts it: a program, or a command as you would type it. Leave empty if you start it yourself.">
          <input value={adding.command} onChange={(e) => setAdding({ ...adding, command: e.target.value })} placeholder={'"C:\\engines\\server.exe" --port 8000'} aria-label="Command that starts it" spellCheck={false} />
        </Row>
        <Row title="Address" about={about(adding.url, adding.command)}>
          <input required={!adding.command.trim()} value={adding.url} onChange={(e) => setAdding({ ...adding, url: e.target.value })} placeholder="http://127.0.0.1:8000" aria-label="Address of the engine" spellCheck={false} />
        </Row>
        <button className="button is-primary" type="submit" disabled={testing !== null}>
          Add and test
        </button>
      </form>
    </>
  );
}

function Engine({
  engine,
  stage,
  testing,
  busy,
  said,
  onTest,
  onChange,
  onRemove,
  onProblem,
}: {
  engine: Place;
  stage: string;
  testing: boolean;
  busy: boolean;
  said?: { good: boolean; text: string };
  onTest: () => void;
  onChange: (part: Partial<Place>) => void;
  onRemove: () => void;
  onProblem: (why: string) => void;
}) {
  const [log, setLog] = useState<string[] | null>(null);
  const up = stage === "ready" || stage === "loading";
  const show = () => (log ? setLog(null) : api.engineLog().then(setLog, (e: Error) => onProblem(e.message)));
  return (
    <details className="card" open={testing || !!said || undefined}>
      <summary>
        {engine.label} {up && <small className="muted">{stage === "ready" ? "running" : "starting"}</small>}
      </summary>
      <Row wide title="Command">
        <Field value={engine.command} aria-label={`Command of ${engine.label}`} placeholder="You start it" onSave={(v) => onChange({ command: v.trim() })} />
      </Row>
      <Row title="Address" about={about(engine.base_url, engine.command)}>
        <Field value={engine.base_url} placeholder={engine.command ? "automatic" : ""} aria-label={`Address of ${engine.label}`} onSave={(v) => onChange({ base_url: v.trim() })} />
      </Row>
      <Row title="Key variable" about="Only if it needs a key: the name of the environment variable that holds it, not the key itself.">
        <Field value={engine.api_key_env} placeholder="optional" aria-label={`Key variable of ${engine.label}`} onSave={(v) => onChange({ api_key_env: v.trim() })} />
      </Row>
      <div className="set-row is-wide">
        <div className="engine-does">
          <button className="button is-primary" disabled={busy} onClick={onTest}>
            {testing ? "Testing…" : "Test"}
          </button>
          {up && (
            <button className="button" onClick={() => api.stopEngine().catch((e: Error) => onProblem(e.message))}>
              Stop
            </button>
          )}
          {(up || log || said) && (
            <button className="button" onClick={show}>
              {log ? "Hide log" : "Show log"}
            </button>
          )}
          <button className="button" onClick={onRemove}>
            Remove
          </button>
        </div>
        {said && <p className={said.good ? "" : "is-bad"}>{said.text}</p>}
        {log && <pre className="log">{log.length ? log.join("\n") : "Nothing yet."}</pre>}
      </div>
    </details>
  );
}
