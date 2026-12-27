import { type ReactNode, useEffect, useRef } from "react";

/** Something shown large over the rest. Clicking beside it or Escape closes it. */
export function Dialog({ title, children, question, onClose }: { title: string; children: ReactNode; question?: boolean; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      onClose();
    };
    // Ahead of the page's own use of Escape.
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [onClose]);
  return (
    <div className="dialog-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={question ? "dialog is-question" : "dialog"} role="dialog" aria-label={title} tabIndex={-1} ref={box}>
        <header>
          <h2>{title}</h2>
          <button className="icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
