import { useState } from "react";
import { api, type Settings, type Shelf, type Skill } from "../lib/api";
import { doubt, slug } from "../lib/work";
import { Row, Switch } from "./Fields";
import type { Change } from "./SettingsPage";

interface Written {
  id?: string;
  name: string;
  about: string;
  text: string;
}

function Editor({ start, onDone, onCancel }: { start: Written; onDone: () => void; onCancel: () => void }) {
  const [now, setNow] = useState(start);
  const [bad, setBad] = useState<string | null>(null);
  return (
    <form
      className="card"
      onSubmit={(e) => {
        e.preventDefault();
        api.saveSkill(now).then(onDone, (why: Error) => setBad(why.message));
      }}
    >
      <Row title="Name" about={now.name.trim() ? <>You pick it with <code>/{slug(now.name)}</code></> : undefined}>
        <input required autoFocus value={now.name} onChange={(e) => setNow({ ...now, name: e.target.value })} placeholder="shorts-script" aria-label="Name" />
      </Row>
      <Row wide title="What it is for" about="One line. Models that pick skills themselves go by this.">
        <input value={now.about} onChange={(e) => setNow({ ...now, about: e.target.value })} placeholder="Writes a script for a 40 second video" aria-label="What it is for" />
      </Row>
      <Row wide title="Instructions" about="How to do the job, step by step, as you would tell a person who is new to it.">
        <textarea required rows={14} value={now.text} onChange={(e) => setNow({ ...now, text: e.target.value })} aria-label="Instructions" />
      </Row>
      {bad && <p className="muted is-bad">{bad}</p>}
      <div className="card-foot">
        <button className="button is-primary" type="submit">
          Save
        </button>
        <button className="button" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function SkillSettings({ settings, shelves, change, onChanged, onProblem }: { settings: Settings; shelves: Shelf[]; change: Change; onChanged: () => void; onProblem: (why: string | null) => void }) {
  const [writing, setWriting] = useState<Written | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const { skills } = settings;
  const set = (part: Partial<Settings["skills"]>) => change({ skills: { ...skills, ...part } });
  const attempt = async (what: () => Promise<unknown>) => {
    onProblem(null);
    setNote(null);
    try {
      await what();
      onChanged();
    } catch (why) {
      onProblem((why as Error).message);
    }
  };
  const copy = (skill: Skill) => attempt(async () => (await api.copySkill(skill.id), setNote(`${skill.name} is yours now, to change as you like.`)));
  const [mine, ...others] = shelves;
  const line = (skill: Skill, shelf: Shelf) => (
    <li key={skill.id}>
      <div>
        <b>/{slug(skill.name)}</b>
        <p title={skill.about}>{skill.about || "It does not say what it is for."}</p>
        {doubt(skill, false) && <p className="is-bad">{doubt(skill, false)}</p>}
      </div>
      {shelf.own ? (
        <>
          <button className="button" onClick={() => attempt(async () => setWriting({ id: skill.id, name: skill.name, about: skill.about, text: (await api.skillText(skill.id)).text }))}>
            Edit
          </button>
          <button className="button" onMouseLeave={() => setSure(null)} onClick={() => (sure === skill.id ? attempt(() => api.removeSkill(skill.id)) : setSure(skill.id))}>
            {sure === skill.id ? "Delete for good?" : "Delete"}
          </button>
        </>
      ) : (
        <button className="button" onClick={() => copy(skill)}>
          Copy to yours
        </button>
      )}
      {shelf.on && <Switch label={`Use ${skill.name}`} on={!skills.off.includes(skill.id)} onChange={(on) => set({ off: on ? skills.off.filter((o) => o !== skill.id) : [...skills.off, skill.id] })} />}
    </li>
  );
  return (
    <>
      <p className="lead">A skill is written instructions for one kind of job. Type / in a chat to pick one, then say what you want done. They are the same kind other AI apps use.</p>
      {writing ? (
        <Editor
          key={writing.id ?? "new"}
          start={writing}
          onCancel={() => setWriting(null)}
          onDone={() => {
            setWriting(null);
            onChanged();
          }}
        />
      ) : (
        <div className="card-foot">
          <button className="button is-primary" onClick={() => setWriting({ name: "", about: "", text: "" })}>
            Write a skill
          </button>
          <button
            className="button"
            onClick={() =>
              attempt(async () => {
                const { path } = await api.pick("Choose a skill, or a folder of them, to copy in");
                if (path) setNote(`Copied in ${(await api.copySkill(path)).count}.`);
              })
            }
          >
            Copy from a folder
          </button>
        </div>
      )}
      {note && <p className="muted">{note}</p>}
      <h3>Yours</h3>
      {mine?.skills.length ? (
        <div className="card">
          <ul className="tool-list">{mine.skills.map((s) => line(s, mine))}</ul>
        </div>
      ) : (
        <p className="muted">None yet.</p>
      )}
      <h3>Found on this PC</h3>
      <p className="muted">Switched on, they are used from where they are, so a change made there counts here too. They are only read, never changed.</p>
      {others.map((shelf) => (
        <details key={shelf.path} className="card tool-card">
          <summary>
            <b>{shelf.label}</b>
            <span className="muted">
              {shelf.skills.length} skill{shelf.skills.length === 1 ? "" : "s"}
            </span>
            <span className="stage" onClick={(e) => e.preventDefault()}>
              {shelf.added ? (
                <button className="button" onClick={() => set({ linked: skills.linked.filter((l) => l !== shelf.path) })}>
                  Remove
                </button>
              ) : (
                <Switch label={`Use the skills of ${shelf.label}`} on={shelf.on} onChange={(on) => set({ linked: on ? [...skills.linked, shelf.path] : skills.linked.filter((l) => l !== shelf.path) })} />
              )}
            </span>
          </summary>
          <p className="muted">
            <code>{shelf.path}</code>
          </p>
          <ul className="tool-list">{shelf.skills.map((s) => line(s, shelf))}</ul>
        </details>
      ))}
      {!others.length && <p className="muted">No other app on this PC has any.</p>}
      <button
        className="button"
        onClick={() =>
          attempt(async () => {
            const { path } = await api.pick("Choose a folder with skills in it");
            if (path && !skills.linked.includes(path)) await set({ linked: [...skills.linked, path] });
          })
        }
      >
        + Use another folder
      </button>
      <div className="card">
        <Row title="Let models pick skills themselves" about="The model then reads a line about every skill with each message, and may turn to one when it fits. Small models sometimes pick the wrong one.">
          <Switch label="Let models pick skills themselves" on={skills.auto} onChange={(auto) => set({ auto })} />
        </Row>
      </div>
    </>
  );
}
