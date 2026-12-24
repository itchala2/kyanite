import { useState } from "react";
import type { Chat, Preset } from "../lib/api";
import { presetOf } from "../lib/chats";
import { Popover } from "./Popover";

/** The preset a chat stands exactly as, if there is one. */
function current(chat: Chat, model: string | null, presets: Preset[]): Preset | undefined {
  const facts = ({ id: _, name: __, ...rest }: Preset) => JSON.stringify(rest, (_key, value) => (value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null).sort()) : value));
  return presets.find((p) => facts(p) === facts({ ...presetOf(chat, p.model && model, ""), id: p.id }));
}

/** Whole setups to switch the chat to: model, instructions, tools, skills and the rest. */
export function Presets({ presets, chat, model, onUse, onKeep, onSettings }: { presets: Preset[]; chat: Chat; model: string | null; onUse: (preset: Preset) => void; onKeep: (name: string) => void; onSettings: () => void }) {
  const [name, setName] = useState<string | null>(null);
  const now = current(chat, model, presets);
  return (
    <Popover name="Presets" className="button" side="right" down label={now ? now.name : "Presets"}>
      {(close) => (
        <div className="menu preset-menu">
          <h3>Presets</h3>
          {presets.map((preset) => (
            <button
              key={preset.id}
              className={preset === now ? "is-on" : ""}
              onClick={() => {
                onUse(preset);
                close();
              }}
            >
              <span>{preset.name}</span>
            </button>
          ))}
          {!presets.length && <p>A preset keeps a model, instructions, tools, skills and reasoning together, to switch to in one click.</p>}
          {name === null ? (
            <button onClick={() => setName("")}>
              <span>Save how this chat is set up</span>
            </button>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                onKeep(name.trim());
                setName(null);
                close();
              }}
            >
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="Coder" aria-label="Name of the preset" />
              <button className="button is-primary" type="submit" disabled={!name.trim()}>
                Save
              </button>
            </form>
          )}
          {presets.length > 0 && (
            <button onClick={onSettings}>
              <small>Change them</small>
            </button>
          )}
        </div>
      )}
    </Popover>
  );
}
