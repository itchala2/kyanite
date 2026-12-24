import { useEffect, useState } from "react";
import { api, type Chat, type Format, type Given, type Sampling, type Skill } from "../lib/api";
import { slug } from "../lib/work";
import { Dialog } from "./Dialog";
import { Area, Field, Picks, Switch, whole } from "./Fields";
import { Copy } from "./Reply";

const FINE: { id: keyof Sampling; name: string; about: string; hint: string; whole?: boolean; group: string }[] = [
  { group: "Picking words", id: "top_p", name: "Top P", about: "Picks only from the likeliest words that add up to this share.", hint: "0.95" },
  { group: "Picking words", id: "top_k", name: "Top K", about: "Picks only from this many of the likeliest words.", hint: "40", whole: true },
  { group: "Picking words", id: "min_p", name: "Min P", about: "Leaves out words this much less likely than the best one.", hint: "0.05" },
  { group: "Picking words", id: "typical_p", name: "Typical P", about: "Below 1, keeps to words that are neither too obvious nor too odd.", hint: "1.0" },
  { group: "Picking words", id: "xtc_probability", name: "XTC chance", about: "How often it skips the most obvious words, for livelier writing. 0.5 is a good start.", hint: "0" },
  { group: "Picking words", id: "xtc_threshold", name: "XTC threshold", about: "Only words at least this likely are skipped.", hint: "0.1" },
  { group: "Picking words", id: "seed", name: "Seed", about: "The same number gives the same reply again.", hint: "random", whole: true },
  { group: "Repeating itself", id: "dry_multiplier", name: "Phrase repeat control (DRY)", about: "Stops it saying whole phrases again. The best one to try first, at 0.8.", hint: "0" },
  { group: "Repeating itself", id: "dry_allowed_length", name: "Shortest phrase", about: "Phrases up to this many tokens may still come back.", hint: "2", whole: true },
  { group: "Repeating itself", id: "dry_penalty_last_n", name: "How far back for phrases", about: "In tokens. -1 is the whole chat.", hint: "64", whole: true },
  { group: "Repeating itself", id: "repeat_penalty", name: "Repeat penalty", about: "Above 1 makes any word it just used less likely.", hint: "1.0" },
  { group: "Repeating itself", id: "repeat_last_n", name: "How far back for words", about: "In tokens. -1 is the whole chat.", hint: "64", whole: true },
  { group: "Repeating itself", id: "presence_penalty", name: "New subjects", about: "Above 0, a word already used is less likely, however often.", hint: "0" },
  { group: "Repeating itself", id: "frequency_penalty", name: "Fewer repeats", about: "Above 0, a word gets less likely each time it is used.", hint: "0" },
];
const COMMON: (keyof Sampling)[] = ["top_p", "seed", "presence_penalty", "frequency_penalty"];

const SHAPES: [Format["kind"] | "", string][] = [
  ["", "Any"],
  ["json", "JSON"],
  ["schema", "JSON like this"],
  ["grammar", "Grammar"],
];
const SAMPLE = `{
  "type": "object",
  "properties": {
    "title": { "type": "string" },
    "tags": { "type": "array", "items": { "type": "string" } }
  },
  "required": ["title", "tags"]
}`;

function Sent({ chat, onClose }: { chat: string; onClose: () => void }) {
  const [sent, setSent] = useState<{ asked: unknown; text: string | null } | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  const [how, setHow] = useState<"text" | "asked">("text");
  useEffect(() => {
    api.sent(chat).then(setSent, (why: Error) => setBad(why.message));
  }, [chat]);
  const said = sent && (how === "text" ? sent.text : JSON.stringify(sent.asked, null, 2));
  return (
    <Dialog title="What the model was last sent" onClose={onClose}>
      {bad && <p className="banner is-bad">{bad}</p>}
      {sent && !sent.asked && <p className="muted">Nothing has been sent in this chat since the app was opened. Say something first.</p>}
      {!!sent?.asked && (
        <>
          <div className="dialog-row">
            <Picks
              value={how}
              options={[
                ["text", "As it reads it"],
                ["asked", "As it was asked"],
              ]}
              onPick={setHow}
            />
            {said && <Copy text={said} />}
          </div>
          <p className="muted">{how === "text" ? "One long text, with the model's own marks in it. Instructions, skills, tools and earlier messages are all here." : "The request itself, with every setting that went along."}</p>
          {said ? <pre className="log">{said}</pre> : <p className="muted">Only a model on this PC can show this, and only while it is loaded.</p>}
        </>
      )}
    </Dialog>
  );
}

/** What this one chat is told and how it is answered. */
export function ChatPanel({
  chat,
  local,
  skills,
  words,
  onError,
  onChange,
  onClose,
}: {
  chat: Chat;
  local: boolean;
  skills: Skill[];
  /** Fills in what skills say. */
  words: (skills: Skill[]) => Promise<Given[]>;
  onError: (why: unknown) => void;
  onChange: (change: Partial<Chat>) => void;
  onClose: () => void;
}) {
  const [looking, setLooking] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const number = (text: string) => (text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : null);
  const fine = FINE.filter((f) => local || COMMON.includes(f.id));
  // One that is on stays in the list, also when its file is gone.
  const listed = [...skills, ...chat.skills.filter((g) => !skills.some((s) => s.id === g.id))];
  return (
    <aside className="side-panel" role="dialog" aria-label="Chat settings">
      <header>
        <div>
          <h2>Chat settings</h2>
          <p>For this chat only. What new chats start with is in Settings.</p>
        </div>
        <button className="icon" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </header>
      <div className="side-body">
        <section>
          <h3>Instructions</h3>
          <textarea rows={7} value={chat.system} onChange={(e) => onChange({ system: e.target.value })} placeholder="Who the model should be, and how it should answer" />
        </section>
        <section>
          <h3>Temperature</h3>
          <div className="slide">
            <input type="range" min={0} max={2} step={0.05} value={chat.temperature ?? 0.8} onChange={(e) => onChange({ temperature: Number(e.target.value) })} aria-label="Temperature" />
            <b>{chat.temperature === null ? "auto" : chat.temperature.toFixed(2)}</b>
            {chat.temperature !== null && <button onClick={() => onChange({ temperature: null })}>Auto</button>}
          </div>
          <em>Low is steady and predictable, high is more surprising.</em>
        </section>
        <section>
          <h3>Longest reply</h3>
          <Field value={chat.maxTokens?.toString() ?? ""} placeholder="No limit" onSave={(v) => onChange({ maxTokens: whole(v) || null })} aria-label="Longest reply in tokens" />
          <em>In tokens, thinking included. A token is about three quarters of a word.</em>
        </section>
        {listed.length > 0 && (
          <details>
            <summary>Skills that stay on{chat.skills.length ? ` (${chat.skills.length})` : ""}</summary>
            <em>The model reads these with every message. For just one message, type / instead.</em>
            {listed.map((skill) => (
              <div key={skill.id} className="panel-switch">
                <span>/{slug(skill.name)}</span>
                <Switch
                  label={skill.name}
                  on={chat.skills.some((s) => s.id === skill.id)}
                  onChange={(on) => {
                    if (!on) return onChange({ skills: chat.skills.filter((s) => s.id !== skill.id) });
                    words([skill as Skill]).then((given) => onChange({ skills: [...chat.skills, ...given] }), onError);
                  }}
                />
              </div>
            ))}
          </details>
        )}
        <details>
          <summary>Advanced</summary>
          {["Picking words", "Repeating itself"].map((group) => (
            <div key={group} className="panel-group">
              <h3>{group}</h3>
              {fine
                .filter((f) => f.group === group)
                .map((f) => (
                  <label key={f.id}>
                    <span>{f.name}</span>
                    <Field
                      value={chat.sampling[f.id]?.toString() ?? ""}
                      placeholder={f.hint}
                      onSave={(v) => {
                        const n = number(v);
                        onChange({ sampling: { ...chat.sampling, [f.id]: n !== null && f.whole ? Math.round(n) : n } });
                      }}
                    />
                    <em>{f.about}</em>
                  </label>
                ))}
            </div>
          ))}
          <div className="panel-group">
            <h3>Stop words</h3>
            <Area rows={2} value={chat.stop.join("\n")} aria-label="Stop words" placeholder="One on each line" onSave={(v) => onChange({ stop: v.split("\n").filter((w) => w.trim()) })} />
            <em>The reply ends as soon as it writes one of these. It is left out of the reply.</em>
          </div>
          <div className="panel-group">
            <h3>Format of replies</h3>
            <Picks value={chat.format?.kind ?? ""} options={SHAPES.filter(([kind]) => local || kind !== "grammar")} onPick={(kind) => onChange({ format: kind ? { kind, text: kind === chat.format?.kind ? chat.format.text : kind === "schema" ? SAMPLE : kind === "grammar" ? 'root ::= "yes" | "no"' : "" } : null })} />
            {chat.format && chat.format.kind !== "json" && <Area rows={8} value={chat.format.text} aria-label="The format" onSave={(text) => onChange({ format: { ...chat.format!, text } })} />}
            <em>{chat.format ? "Every reply has to fit this. Tools and reasoning are off while it is set." : "For replies another program will read. JSON is a common way to write lists and facts."}</em>
          </div>
          <div className="panel-group">
            <h3>What is sent</h3>
            <button className="button" onClick={() => setLooking(true)}>
              See exactly what was sent
            </button>
          </div>
        </details>
      </div>
      {looking && <Sent chat={chat.id} onClose={() => setLooking(false)} />}
    </aside>
  );
}
