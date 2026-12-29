import { useState } from "react";
import { api, type Overview, type Settings } from "../lib/api";
import { startUpdate } from "../lib/leaving";
import { Row, Switch } from "./Fields";

type Update = Overview["update"];
const AWAY = "kyanite.update-away";
const far = (update: Update) => (update.total ? ` ${Math.min(100, Math.floor((update.done / update.total) * 100))}%` : "");

/** Says there is a newer Kyanite. Put away with the X, it stays away until there is one newer still. */
export function UpdateBanner({ update, waiting, onProblem }: { update: Update; waiting: boolean; onProblem: (why: unknown) => void }) {
  const [away, setAway] = useState(() => localStorage.getItem(AWAY));
  const { found, stage, problem } = update;
  const going = stage === "fetching" || stage === "ready";
  if (!found || (!going && away === found)) return null;
  const close = () => {
    if (going) return void api.stopUpdate().catch(onProblem);
    localStorage.setItem(AWAY, found);
    setAway(found);
  };
  return (
    <div className="banner is-update" role="status">
      <span>{stage === "fetching" ? `Getting the update…${far(update)}` : stage === "ready" ? (waiting ? "Kyanite updates as soon as this reply is done." : "Updating…") : (problem ?? "A new version of Kyanite is available.")}</span>
      {!going && (
        <button className="button is-primary" onClick={() => startUpdate().catch(onProblem)}>
          {problem ? "Try again" : "Update and restart"}
        </button>
      )}
      <button className="icon" onClick={close} aria-label={going ? "Don't update now" : "Put this away"} title={going ? "Don't update now" : "You can still update later, in Settings"}>
        ×
      </button>
    </div>
  );
}

export function UpdateSettings({ settings, update, waiting, change, onProblem }: { settings: Settings; update: Update | undefined; waiting: boolean; change: (part: Partial<Settings>) => unknown; onProblem: (why: string) => void }) {
  if (!update) return null;
  const { found, stage, page, problem } = update;
  const attempt = (what: Promise<unknown>) => void what.catch((e: Error) => onProblem(e.message));
  const says = !page
    ? "This copy was made without a place to get updates from."
    : stage === "looking"
      ? "Checking…"
      : stage === "fetching"
        ? `Getting version ${found}…${far(update)}`
        : stage === "ready"
          ? waiting
            ? "It updates as soon as the reply being written is done."
            : "Updating…"
          : (problem ?? (found ? `Version ${found} is available. Your chats, settings and models stay as they are.` : update.newest ? "This is the newest version." : null));
  return (
    <div className="card">
      <Row title={`Kyanite ${update.now}`} about={says}>
        {page &&
          (stage === "fetching" || stage === "ready" ? (
            <button className="button" onClick={() => attempt(api.stopUpdate())}>
              Stop
            </button>
          ) : found ? (
            <button className="button is-primary" onClick={() => attempt(startUpdate())}>
              Update and restart
            </button>
          ) : (
            <button className="button" disabled={stage === "looking"} onClick={() => attempt(api.lookForUpdate())}>
              Check for updates
            </button>
          ))}
      </Row>
      {page && (
        <>
          <Row
            title="Check by itself"
            about="When Kyanite opens and every few hours, it asks GitHub which version is the newest. GitHub sees your internet address, like any website you visit. Nothing about you or your chats is sent, and nothing is updated until you say so."
          >
            <Switch label="Check by itself" on={settings.update_look} onChange={(update_look) => change({ update_look })} />
          </Row>
          <Row title="What is new" about="Every version and what changed in it is on GitHub.">
            <button className="button" onClick={() => attempt(api.openLink(page))}>
              Open GitHub
            </button>
          </Row>
        </>
      )}
    </div>
  );
}
