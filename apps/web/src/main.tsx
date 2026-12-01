import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { applyTheme, readPreference } from "./prefs.ts";
import "./styles.css";

applyTheme(readPreference("theme") ?? "system");
const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(<StrictMode><App /></StrictMode>);
