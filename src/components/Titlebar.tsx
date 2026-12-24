import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { Logo } from "./Logo";

/** True inside the desktop app; false when the dashboard runs in a browser. */
export const IS_DESKTOP = "__TAURI_INTERNALS__" in window;

/** Kyanite's own title bar: the window has no system one. */
export function Titlebar({ title = "Kyanite Core" }: { title?: string }) {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let stop: (() => void) | undefined;
    let gone = false;
    const check = () => appWindow.isMaximized().then((is) => !gone && setMaximized(is));
    check();
    appWindow.onResized(check).then((unlisten) => {
      if (gone) unlisten();
      else stop = unlisten;
    });
    return () => {
      gone = true;
      stop?.();
    };
  }, []);

  const appWindow = getCurrentWindow();
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-brand" data-tauri-drag-region>
        <Logo size={16} />
        <span data-tauri-drag-region>{title}</span>
      </div>
      <div className="titlebar-buttons">
        <button aria-label="Minimize" onClick={() => appWindow.minimize()}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0 5h10" stroke="currentColor" />
          </svg>
        </button>
        <button aria-label={maximized ? "Restore" : "Maximize"} onClick={() => appWindow.toggleMaximize()}>
          <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            {maximized ? (
              <path d="M2.5 2.5v-2h7v7h-2M.5 2.5h7v7h-7z" stroke="currentColor" />
            ) : (
              <path d="M.5.5h9v9h-9z" stroke="currentColor" />
            )}
          </svg>
        </button>
        <button aria-label="Close" className="is-close" onClick={() => appWindow.close()}>
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path d="M0 0l10 10M10 0L0 10" stroke="currentColor" />
          </svg>
        </button>
      </div>
    </header>
  );
}
