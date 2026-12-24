import { useEffect, useState } from "react";
import { api, type Door, type Settings, type Share } from "../lib/api";
import { size } from "../lib/chats";
import { Advanced, Area, Field, Row, Switch, whole } from "./Fields";
import { Copy } from "./Reply";
import type { Change } from "./SettingsPage";

/** Lets other programs use the models here. */
export function ShareSettings({ settings, change, onProblem }: { settings: Settings; change: Change; onProblem: (why: string) => void }) {
  const [door, setDoor] = useState<Door | null>(null);
  const [shown, setShown] = useState(false);
  const { share } = settings;
  const look = () => api.share().then(setDoor, () => {});
  useEffect(() => {
    look();
    const timer = setInterval(look, 1500);
    return () => clearInterval(timer);
  }, []);
  const set = (part: Partial<Share>) => change({ share: { ...share, ...part } }).then(look);
  const withKey = async (part: Partial<Share>) => {
    try {
      await set({ ...part, key: (await api.newKey()).key });
    } catch (why) {
      onProblem((why as Error).message);
    }
  };
  const address = door?.address ?? `http://127.0.0.1:${share.port}/v1`;
  return (
    <>
      <p className="lead">Lets other programs on this PC use your models, like an app you are building. It speaks the OpenAI format, and Anthropic's too, so most programs only need the address and the key.</p>
      <div className="card">
        <Row title="Let other programs use my models" about={door?.problem ? <span className="is-bad">{door.problem}</span> : share.on ? (door?.address ? "It is on." : "Starting.") : "It is off."}>
          <Switch label="Let other programs use my models" on={share.on} onChange={(on) => (on && !share.key ? withKey({ on }) : set({ on }))} />
        </Row>
        <Row title="Address" about={<code>{address}</code>}>
          <span className="card-actions">
            <Copy text={address} />
          </span>
        </Row>
        <Row title="Key" about={share.key ? <code>{shown ? share.key : `${share.key.slice(0, 6)}${"•".repeat(14)}`}</code> : "One is made when you switch this on."}>
          {share.key && (
            <span className="card-actions">
              <button onClick={() => setShown(!shown)}>{shown ? "Hide" : "Show"}</button>
              <Copy text={share.key} />
              <button onClick={() => withKey({})}>New key</button>
            </span>
          )}
        </Row>
      </div>
      <Advanced>
        <Row title="Port" about="The number at the end of the address. Change it if another program already uses it.">
          <Field value={String(share.port)} aria-label="Port" onSave={(v) => whole(v) && set({ port: Math.min(65535, whole(v)!) })} />
        </Row>
        <Row title="Load a model when a program asks for it" about="Off, programs can only use the model you have loaded yourself.">
          <Switch label="Load a model when a program asks for it" on={share.load} onChange={(load) => set({ load })} />
        </Row>
        <Row wide title="Websites that may use it (CORS)" about="One address on each line, like https://example.com, or * for any website. Empty, no website can.">
          <Area rows={2} value={share.sites.join("\n")} placeholder="http://localhost:3000" aria-label="Websites" onSave={(v) => set({ sites: v.split("\n").map((s) => s.trim()).filter(Boolean) })} />
          {share.sites.includes("*") && <p className="is-bad">Any website you have open can then try to use your models. It still needs the key.</p>}
        </Row>
        <Row
          title="Let other devices on my network use it"
          about={
            share.network ? (
              <>
                Your phone or another PC can use {door?.network ? <code>{door.network}</code> : "it"} with the key. Windows may ask you to allow it. Only do this on a network you trust: what is sent can be read on the way.
              </>
            ) : (
              "Like your phone, or another PC at home."
            )
          }
        >
          <Switch label="Let other devices on my network use it" on={share.network} onChange={(network) => set({ network })} />
        </Row>
        <Row title="Detailed log" about="Keeps what was asked for and answered, and not only that it was.">
          <Switch label="Detailed log" on={share.detailed} onChange={(detailed) => set({ detailed })} />
        </Row>
        <Row title="Leave out what was said" about="The log then has the settings of each request, but none of its words.">
          <Switch label="Leave out what was said" on={share.hide} onChange={(hide) => set({ hide })} />
        </Row>
        <Row title="Log" about="The last requests since the app was opened. The files have more.">
          <span className="card-actions">
            <button onClick={() => api.openFolder("logs").catch((e: Error) => onProblem(e.message))}>Open folder</button>
            <button onClick={() => api.clearShareLog().then(look, (e: Error) => onProblem(e.message))}>Clear</button>
          </span>
        </Row>
        {door && door.log.length > 0 ? (
          <div className="log">
            {[...door.log].reverse().map((l, n) => (
              <details key={`${l.at} ${n}`}>
                <summary className={l.status >= 400 ? "is-bad" : ""}>
                  {new Date(l.at).toLocaleTimeString()} {l.status} {l.path} {l.model} {(l.ms / 1000).toFixed(1)}s {l.sent > 0 && size(l.sent)}
                </summary>
                {l.asked && <pre>{l.asked}</pre>}
                {l.answer && <pre>{l.answer}</pre>}
              </details>
            ))}
          </div>
        ) : (
          <p className="muted">Nothing has been asked yet.</p>
        )}
      </Advanced>
    </>
  );
}
