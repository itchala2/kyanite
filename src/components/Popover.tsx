import { type ReactNode, useEffect, useRef, useState } from "react";

/** A button with something that opens out of it. Clicking away or Escape closes it. */
export function Popover({
  label,
  name,
  className = "",
  side = "left",
  down = false,
  disabled = false,
  children,
}: {
  label: ReactNode;
  name: string;
  className?: string;
  side?: "left" | "right";
  /** Opens below the button and not above it. */
  down?: boolean;
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      setOpen(false);
    };
    window.addEventListener("mousedown", away);
    // Ahead of the page's own use of Escape.
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <div className="popover" ref={wrap}>
      <button className={`${className}${open ? " is-open" : ""}`} aria-label={name} aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && <div className={`popover-box is-${side}${down ? " is-down" : ""}`}>{children(() => setOpen(false))}</div>}
    </div>
  );
}
