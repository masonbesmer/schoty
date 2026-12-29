import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { PublicBoardPage, publicSource } from "./Public.tsx";
import { applyTheme, readPreference } from "./prefs.ts";
import { applyAccent, cachedAccent } from "./accent.ts";
import "@schoty/design-tokens/tokens.css";
import "./styles.css";
import "./css/ux.css";
import { installTooltips } from "./tooltip.ts";
import { holdCarried } from "./carried.ts";

applyTheme(readPreference("theme") ?? "system");
// Without a known accent the workspace's outline is drawn in graphite, so it does not turn from blue to the person's own (P28-007).
applyAccent(cachedAccent() ?? (location.pathname === "/" ? "graphite" : "blue"));
installTooltips();
// What a flow that ended in a page load left to say (peak-end rule), taken out of the address before any page rewrites it.
holdCarried();
const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
// Public boards (/p/…) render alone: no session, shell or realtime requests.
const isPublic = location.pathname.startsWith("/p/");
createRoot(root).render(<StrictMode>{isPublic ? <PublicBoardPage source={publicSource(location.pathname)} /> : <App />}</StrictMode>);
