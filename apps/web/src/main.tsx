import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { PublicBoardPage, publicSource } from "./Public.tsx";
import { applyTheme, readPreference } from "./prefs.ts";
import { applyAccent, cachedAccent } from "./accent.ts";
import "@schoty/design-tokens/tokens.css";
import "./styles.css";
import { installTooltips } from "./tooltip.ts";

applyTheme(readPreference("theme") ?? "system");
applyAccent(cachedAccent());
installTooltips();
const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
// Public boards (/p/…) render alone: no session, shell or realtime requests.
const isPublic = location.pathname.startsWith("/p/");
createRoot(root).render(<StrictMode>{isPublic ? <PublicBoardPage source={publicSource(location.pathname)} /> : <App />}</StrictMode>);
