import { createAtlasClient } from "@atlas/sdk";
import { useEffect, useState } from "react";

const client = createAtlasClient();

type Readiness = { state: "loading" } | { state: "ready"; version: string } | { state: "not_ready"; failed: string[] } | { state: "unreachable" };

/** Instance status shell (P1-1). Sign-in and the app shell arrive in P1-5. */
export function App() {
  const [status, setStatus] = useState<Readiness>({ state: "loading" });

  useEffect(() => {
    const ctl = { cancelled: false };
    void (async () => {
      try {
        const [health, ready] = await Promise.all([client.GET("/health"), client.GET("/ready")]);
        if (ctl.cancelled) return;
        const body = ready.data ?? ready.error;
        if (ready.response.ok && health.data) setStatus({ state: "ready", version: health.data.version });
        else setStatus({ state: "not_ready", failed: body.checks.filter((c) => !c.ok).map((c) => c.name) });
      } catch {
        if (!ctl.cancelled) setStatus({ state: "unreachable" });
      }
    })();
    return () => { ctl.cancelled = true; };
  }, []);

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: "36rem", margin: "4rem auto", padding: "0 1rem" }}>
      <h1>Atlas</h1>
      <p role="status" aria-live="polite">
        {status.state === "loading" && "Checking server…"}
        {status.state === "ready" && `Server ready · version ${status.version}`}
        {status.state === "not_ready" && `Server not ready: ${status.failed.join(", ") || "unknown"}`}
        {status.state === "unreachable" && "Server unreachable."}
      </p>
    </main>
  );
}
