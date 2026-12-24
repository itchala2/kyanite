import { type ReactNode, useEffect, useState } from "react";

// The parts settings are built from.

/** A box that is saved when you leave it or press Enter, not on every key. */
export function Field({ value, onSave, ...rest }: { value: string; onSave: (value: string) => void; placeholder?: string; "aria-label"?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      {...rest}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        if (text === value) return;
        onSave(text);
        // If it was not taken, what is really set shows again.
        setText(value);
      }}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

export function Area({ value, onSave, rows, ...rest }: { value: string; onSave: (value: string) => void; rows: number; placeholder?: string; "aria-label"?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <textarea {...rest} rows={rows} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => text !== value && onSave(text)} />;
}

export const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : null);

export function Row({ title, about, wide, children }: { title: string; about?: ReactNode; wide?: boolean; children?: ReactNode }) {
  return (
    <div className={`set-row${wide ? " is-wide" : ""}`}>
      <div>
        <strong>{title}</strong>
        {about && <p>{about}</p>}
      </div>
      {children}
    </div>
  );
}

export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch${on ? " is-on" : ""}`} onClick={() => onChange(!on)}>
      <i />
    </button>
  );
}

export function Picks<T extends string>({ value, options, onPick }: { value: T; options: [T, string][]; onPick: (value: T) => void }) {
  return (
    <div className="picks">
      {options.map(([id, name]) => (
        <button key={id} className={id === value ? "is-on" : ""} aria-pressed={id === value} onClick={() => onPick(id)}>
          {name}
        </button>
      ))}
    </div>
  );
}

/** What few people need, out of the way until it is asked for. */
export function Advanced({ children }: { children: ReactNode }) {
  return (
    <details className="card">
      <summary>Advanced</summary>
      {children}
    </details>
  );
}
