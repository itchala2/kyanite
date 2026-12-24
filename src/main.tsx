import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { IS_DESKTOP } from "./components/Titlebar";
import { applyAccent } from "./lib/accent";
import { applyLook } from "./lib/prefs";
import "./styles.css";

// The desktop window is translucent; a browser tab gets a solid background.
document.documentElement.classList.toggle("desktop", IS_DESKTOP);
applyAccent();
applyLook();
// No browser right-click menu, except in a text box and on selected text, for copy and paste. Shift brings it anywhere.
window.addEventListener("contextmenu", (event) => {
  if (event.shiftKey) return;
  const on = event.target as HTMLElement | null;
  if (on?.closest("input, textarea") || window.getSelection()?.toString()) return;
  event.preventDefault();
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
