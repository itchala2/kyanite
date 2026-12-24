import type { Info, Server, ServerState } from "../lib/api";
import { isPrism, ruleFor } from "../lib/tools";
import { Switch } from "./Fields";
import { Popover } from "./Popover";

/** How a server stands, in a few words. */
export function standingOf(server: Server, state: ServerState | undefined): string {
  if (!state) return isPrism(server) ? "when Kyanite Prism is open" : "not started";
  if (state.stage === "connecting") return "starting";
  if (state.stage === "failed") return "could not be reached";
  const on = state.tools.filter((tool) => ruleFor(server, tool) !== "off").length;
  return `${on === state.tools.length ? on : `${on} of ${state.tools.length}`} tool${state.tools.length === 1 ? "" : "s"}`;
}

/** Which tools this chat has. */
export function Tools({
  on,
  servers,
  states,
  info,
  onChange,
  onSettings,
}: {
  on: string[];
  servers: Server[];
  states: Record<string, ServerState>;
  info: Info | null;
  onChange: (on: string[]) => void;
  onSettings: () => void;
}) {
  const live = servers.filter((s) => on.includes(s.id));
  const failed = live.some((s) => states[s.id]?.stage === "failed");
  return (
    <Popover
      name="Tools"
      className="chip"
      label={
        <>
          <span className="chip-dim">Tools</span> {live.length || "none"}
          {failed && <i className="chip-bad" aria-label="One could not be reached" />}
        </>
      }
    >
      {(close) => (
        <div className="menu tool-menu">
          <h3>Tools in this chat</h3>
          {servers.map((server) => (
            <div key={server.id} className="tool-row">
              <span>
                <b>{server.name}</b>
                <small className={on.includes(server.id) && states[server.id]?.stage === "failed" ? "is-bad" : ""}>{on.includes(server.id) ? standingOf(server, states[server.id]) : "off"}</small>
              </span>
              <Switch label={server.name} on={on.includes(server.id)} onChange={(now) => onChange(now ? [...on, server.id] : on.filter((id) => id !== server.id))} />
            </div>
          ))}
          <button
            onClick={() => {
              onSettings();
              close();
            }}
          >
            <small>{servers.length ? "Add or change tools" : "Add your first tools"}</small>
          </button>
          {info && !info.tools && live.length > 0 && <p>This model was not made for tools. It may use them badly, or not at all.</p>}
          {servers.length > 0 && <p>The model reads about every tool each time, so fewer leaves more room. The ring shows how much.</p>}
        </div>
      )}
    </Popover>
  );
}
