import type { Info } from "../lib/api";
import { Popover } from "./Popover";

const NAMES: Record<string, string> = { auto: "Auto", off: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
/** What a level means for a model without levels of its own: how long it may think. Kept in step with set_effort in server.rs. */
const CAPS: Record<string, string> = { low: "up to 1,000 tokens", medium: "up to 4,000 tokens", high: "up to 16,000 tokens", max: "as long as it likes" };

export const effortName = (effort: string) => NAMES[effort] ?? effort;

/** How hard the model thinks before it answers. */
export function Effort({ effort, info, local, onPick }: { effort: string; info: Info | null; local: boolean; onPick: (effort: string) => void }) {
  const own = info?.efforts ?? [];
  const levels = own.length ? own : ["low", "medium", "high", "max"];
  const cannot = info !== null && !info.thinks;
  const about = (level: string) => {
    if (level === "auto") return "as the model was made";
    if (level === "off") return "answers straight away";
    return own.length || !local ? "" : (CAPS[level] ?? "");
  };
  return (
    <Popover
      name="Reasoning"
      className="chip"
      disabled={cannot}
      label={
        <>
          <span className="chip-dim">Reasoning</span> {cannot ? "none" : effortName(effort)}
        </>
      }
    >
      {(close) => (
        <div className="menu">
          <h3>Reasoning</h3>
          {["auto", "off", ...levels].map((level) => (
            <button
              key={level}
              className={level === effort ? "is-on" : ""}
              onClick={() => {
                onPick(level);
                close();
              }}
            >
              <span>{effortName(level)}</span>
              <small>{about(level)}</small>
            </button>
          ))}
          <p>
            {own.length
              ? "These are this model's own levels."
              : !local
                ? "Passed on to the model. Whether it takes notice is up to the place it runs."
                : info
                  ? "This model has no levels of its own, so its reasoning is cut short at a limit."
                  : "Once the model is loaded, this shows what it can really do."}
          </p>
        </div>
      )}
    </Popover>
  );
}
