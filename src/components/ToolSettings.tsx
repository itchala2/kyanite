import { useEffect, useState } from "react";
import { api, type Server, type ServerState, type Settings } from "../lib/api";
import { line, pairs, pasted, type Rule, ruleFor, unpaired, words } from "../lib/tools";
import { Area, Field, Picks, Row, Switch } from "./Fields";
import type { Change } from "./SettingsPage";
import { standingOf } from "./Tools";

const RULES: [Rule, string][] = [
  ["allow", "Allow"],
  ["ask", "Ask me"],
  ["off", "Off"],
];

export function ToolSettings({ settings, states, kyanite, change }: { settings: Settings; states: Record<string, ServerState>; kyanite: boolean; change: Change }) {
  const [text, setText] = useState("");
  const [bad, setBad] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const ids = settings.servers.map((s) => s.id).join(" ");
  // Started while they are looked at, so what each one can do is there to be seen.
  useEffect(() => {
    if (ids) api.toolsReady(ids.split(" ")).catch(() => {});
  }, [ids]);
  const set = (id: string, part: Partial<Server>) => change({ servers: settings.servers.map((s) => (s.id === id ? { ...s, ...part } : s)) }).then((ok) => {
      if (ok) api.toolsReady([id]).catch(() => {});
    });
  const add = () => {
    try {
      const found = pasted(text);
      setBad(null);
      change({ servers: [...settings.servers, ...found] }).then((ok) => {
        if (!ok) return;
        setText("");
        setOpen(found[0].id);
      });
    } catch (why) {
      setBad((why as Error).message);
    }
  };
  return (
    <>
      <p className="lead">Tools let a model do things: search the web, read files, work in another app. They come from MCP servers. Any works here, except ones that make you sign in on a web page.</p>
      <div className="card">
        <Row title="Show my chats in Kyanite" about={`While the Kyanite app is open on this PC, it sees what you ask, which tools are used and the answers. Not the reasoning. It is ${kyanite ? "open" : "not open"} now.`}>
          <Switch label="Show my chats in Kyanite" on={settings.kyanite} onChange={(on) => change({ kyanite: on })} />
        </Row>
      </div>
      <div className="card">
        <Row wide title="Add a server" about="Paste its setup text, its web address, or the command that starts it.">
          <textarea className="mono" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={'npx -y some-mcp-server\n\nor  { "mcpServers": { ... } }'} aria-label="Setup text, address or command" spellCheck={false} />
          {bad && <p className="is-bad">{bad}</p>}
          <button className="button is-primary" disabled={!text.trim()} onClick={add}>
            Add
          </button>
          <p>A server can do anything on this PC that you can, so only add ones you trust.</p>
        </Row>
      </div>
      {settings.servers.map((server) => (
        <Card
          key={server.id}
          server={server}
          state={states[server.id]}
          open={open === server.id}
          onOpen={(now) => setOpen(now ? server.id : null)}
          set={(part) => set(server.id, part)}
          onRemove={() => change({ servers: settings.servers.filter((s) => s.id !== server.id) })}
        />
      ))}
    </>
  );
}

function Card({
  server,
  state,
  open,
  onOpen,
  set,
  onRemove,
}: {
  server: Server;
  state: ServerState | undefined;
  open: boolean;
  onOpen: (open: boolean) => void;
  set: (part: Partial<Server>) => void;
  onRemove: () => void;
}) {
  const [sure, setSure] = useState(false);
  const tools = state?.tools ?? [];
  const all = (rule: Rule) => set({ rules: Object.fromEntries(tools.map((t) => [t.name, rule])) });
  return (
    <details className="card tool-card" open={open}>
      <summary
        onClick={(e) => {
          e.preventDefault();
          onOpen(!open);
        }}
      >
        <b>{server.name}</b>
        <span className={`stage is-${state?.stage ?? "idle"}`}>{standingOf(server, state)}</span>
      </summary>
      {open && (
        <>
          {state?.problem && (
            <div className="set-row is-wide">
              <p className="banner is-bad">{state.problem}</p>
              <button className="button" onClick={() => api.restartTools(server.id)}>
                Try again
              </button>
            </div>
          )}
          <Row title="On in new chats" about="It can be switched in each chat, beside Reasoning.">
            <Switch label="On in new chats" on={server.on} onChange={(on) => set({ on })} />
          </Row>
          {tools.length > 0 && (
            <div className="set-row is-wide">
              <div className="tool-head">
                <div>
                  <strong>What it can do</strong>
                  <p>Tools that say they only read are allowed from the start. The rest ask you first.</p>
                </div>
                <div className="picks">
                  {RULES.map(([rule, name]) => (
                    <button key={rule} onClick={() => all(rule)}>
                      {rule === "ask" ? "Ask for all" : rule === "off" ? "All off" : `${name} all`}
                    </button>
                  ))}
                </div>
              </div>
              <ul className="tool-list">
                {tools.map((tool) => (
                  <li key={tool.name}>
                    <div>
                      <b>{tool.title || tool.name}</b>
                      {tool.about && <p title={tool.about}>{tool.about}</p>}
                    </div>
                    <Picks value={ruleFor(server, tool)} options={RULES} onPick={(rule) => set({ rules: { ...server.rules, [tool.name]: rule } })} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <details className="tool-more">
            <summary>How it is reached</summary>
            <Row title="Name">
              <Field value={server.name} aria-label="Name of the server" onSave={(name) => name.trim() && set({ name: name.trim() })} />
            </Row>
            {server.url ? (
              <>
                <Row wide title="Address">
                  <Field value={server.url} aria-label="Address of the server" onSave={(url) => set({ url: url.trim() })} />
                </Row>
                <Row wide title="Headers" about="One on each line, like Authorization: Bearer ${MY_KEY}. ${MY_KEY} is filled in from an environment variable, so the key is not kept here.">
                  <Area rows={2} value={unpaired(server.headers, ":")} aria-label="Headers" onSave={(v) => set({ headers: pairs(v, ":") })} />
                </Row>
              </>
            ) : (
              <>
                <Row wide title="Command">
                  <Field
                    value={line(server.command, server.args)}
                    aria-label="Command"
                    onSave={(v) => {
                      const [command, ...args] = words(v);
                      if (command) set({ command, args });
                    }}
                  />
                </Row>
                <Row wide title="Environment" about="One on each line, like API_KEY=${MY_KEY}. ${MY_KEY} is filled in from an environment variable of this PC, so the key is not kept here.">
                  <Area rows={2} value={unpaired(server.env, "=")} aria-label="Environment" onSave={(v) => set({ env: pairs(v, "=") })} />
                </Row>
              </>
            )}
            {!!state?.log.length && <pre className="log">{state.log.join("\n")}</pre>}
          </details>
          <div className="set-row">
            <button className="button" onClick={() => api.restartTools(server.id)}>
              Restart
            </button>
            <button className="button is-bad" onClick={() => (sure ? onRemove() : setSure(true))} onBlur={() => setSure(false)}>
              {sure ? "Remove it?" : "Remove"}
            </button>
          </div>
        </>
      )}
    </details>
  );
}
