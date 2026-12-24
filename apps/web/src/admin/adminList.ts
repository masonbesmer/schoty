import { useCallback, useEffect, useState } from "react";

/**
 * A list on /admin, read when the page opens and again after each change made here (`load`). A list that was read stays while it
 * is read again, and an error stays until the next answer, so `LoadFailed` keeps its place meanwhile (`busy`). `read` must keep
 * its identity. `onReady` hears of the first answer, whatever it is: the page shows its sections together.
 */
export function useAdminList<T>(read: (signal: AbortSignal) => Promise<T[]>, onReady?: () => void) {
  const [rows, setRows] = useState<T[]>();
  const [error, setError] = useState<unknown>();
  const [asked, setAsked] = useState(0);
  const [answered, setAnswered] = useState(-1);
  const load = useCallback(() => { setAsked((n) => n + 1); }, []);
  useEffect(() => {
    const request = new AbortController();
    void read(request.signal).then((found) => { setRows(found); setError(undefined); setAnswered(asked); }, (reason: unknown) => {
      if (request.signal.aborted) return;
      setError(reason);
      setAnswered(asked);
    });
    return () => { request.abort(); };
  }, [read, asked]);
  const ready = answered >= 0;
  useEffect(() => { if (ready) onReady?.(); }, [ready, onReady]);
  return { rows, error, busy: answered !== asked, load };
}
