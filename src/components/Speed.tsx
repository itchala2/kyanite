import { useState } from "react";
import { api, type Download, type Model, type Tuning } from "../lib/api";
import { size } from "../lib/chats";
import { Row, Switch } from "./Fields";

const nameOf = (path: string) => path.split(/[\\/]/).pop();

/** What can make one model faster. Off unless you turn it on. */
export function Speed({ model, tuning, downloads, misfit, onChange, onProblem }: { model: Model; tuning: Tuning; downloads: Download[]; /** The helper file it was loaded with, if that turned out to be for another model. */ misfit: string | null; onChange: (part: Partial<Tuning>) => void; onProblem: (why: string) => void }) {
  /** undefined: nobody has looked. null: there is none. */
  const [helper, setHelper] = useState<{ name: string; size: number } | null>();
  const [busy, setBusy] = useState(false);
  const does = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await what();
    } catch (e) {
      onProblem((e as Error).message);
    }
    setBusy(false);
  };
  const look = () => does(async () => setHelper((await api.findHelper(model.id)).helper));
  const coming = helper && downloads.find((d) => d.helper && d.name === helper.name && d.stage !== "done");
  const choose = async () => {
    const { path } = await api.pick("Choose a helper file", "gguf");
    if (path) onChange({ helper: path });
  };
  const about = () => {
    if (tuning.helper) return nameOf(tuning.helper);
    if (model.helper) return model.helper;
    if (coming) return coming.stage === "failed" ? coming.problem : `Downloading · ${size(coming.done)} of ${size(coming.total)}`;
    if (model.guess === "inside") return "Built into this model.";
    if (helper) return `${helper.name} · ${size(helper.size)}`;
    return helper === null ? "None found for this model. It guesses from the chat only." : "Lets this model guess more.";
  };
  return (
    <>
      {model.experts && (
        <Row title="Expert cache" about="For models too big for the graphics card. Keeps the most used experts on it.">
          <Switch label="Expert cache" on={tuning.expert_cache} onChange={(expert_cache) => onChange({ expert_cache })} />
        </Row>
      )}
      <Row title="Guess ahead" about="Guesses the next words, then checks them. Can be faster.">
        <Switch
          label="Guess ahead"
          on={tuning.guess}
          onChange={(guess) => {
            onChange({ guess });
            if (guess && !model.guess && !tuning.helper) void look();
          }}
        />
      </Row>
      {tuning.guess && (
        <Row title="Helper file" about={misfit && nameOf(misfit) === about() ? <span className="is-bad">{about()} · made for another model, so it isn't used</span> : about()}>
          <div className="engine-does">
            {!coming && !tuning.helper && !model.guess && helper !== null && (
              <button className="button" disabled={busy} onClick={() => (helper ? void does(() => api.getHelper(model.id)) : void look())}>
                {helper ? "Download" : busy ? "Looking…" : "Look for one"}
              </button>
            )}
            {coming?.stage === "failed" && !tuning.helper && (
              <button className="button" onClick={() => void does(() => api.download("resume", coming.id))}>
                Try again
              </button>
            )}
            {tuning.helper && (
              <button className="button" onClick={() => onChange({ helper: "" })}>
                Remove
              </button>
            )}
            <button className="button" onClick={() => void does(choose)}>
              Choose a file
            </button>
          </div>
        </Row>
      )}
    </>
  );
}
