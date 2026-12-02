import { getCurrentWindow } from "@tauri-apps/api/window";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { FloatingWidget } from "./components/FloatingWidget";
import { isTauri } from "./lib/env";
import "./styles.css";

const container = document.getElementById("root");
if (!container) {
  throw new Error("No se encontró el elemento #root");
}

const isFloating = isTauri() && getCurrentWindow().label === "floating";
if (isFloating) {
  document.documentElement.classList.add("floating-root");
}

createRoot(container).render(
  <StrictMode>
    {isFloating ? <FloatingWidget /> : <App />}
  </StrictMode>,
);
