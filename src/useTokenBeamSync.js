import { useCallback, useEffect, useRef, useState } from "react";
import { SourceSession, DEFAULT_SYNC_SERVER_URL } from "token-beam";
import { buildThemeBeamPayload } from "./tokenBeamPayload.js";

/** Must be `web` or `receiver` — the sync server only treats those as the source (session host). */
const CLIENT_TYPE = "web";
const DEBOUNCE_MS = 200;

/**
 * When enabled, opens a Token Beam source session and pushes themeJSON when a peer connects or the theme changes.
 */
export function useTokenBeamSync(themeJSON, { enabled }) {
  const [state, setState] = useState("idle");
  const [sessionToken, setSessionToken] = useState("");
  const [hasPeer, setHasPeer] = useState(false);
  const [error, setError] = useState(null);

  const sessionRef = useRef(null);
  const cleanupRef = useRef([]);
  const themeRef = useRef(themeJSON);
  themeRef.current = themeJSON;
  const debounceRef = useRef(null);

  const disconnect = useCallback(() => {
    for (const fn of cleanupRef.current) {
      try {
        fn();
      } catch {
        /* ignore */
      }
    }
    cleanupRef.current = [];
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    sessionRef.current?.disconnect();
    sessionRef.current = null;
    setSessionToken("");
    setHasPeer(false);
    setState("idle");
    setError(null);
  }, []);

  const connect = useCallback(async () => {
    disconnect();
    setError(null);
    setState("connecting");

    const session = new SourceSession({
      serverUrl: DEFAULT_SYNC_SERVER_URL,
      clientType: CLIENT_TYPE,
      origin: "Theme Studio",
      icon: { type: "unicode", value: "🎨" },
    });
    sessionRef.current = session;

    const unsubs = [
      session.on("state", ({ current }) => setState(current)),
      session.on("paired", ({ sessionToken: t }) => {
        if (t) setSessionToken(t);
      }),
      session.on("peer-connected", () => {
        setHasPeer(true);
        session.sync(buildThemeBeamPayload(themeRef.current));
      }),
      session.on("peer-disconnected", () => setHasPeer(false)),
      session.on("error", ({ message }) => setError(message)),
      session.on("warning", ({ message }) => setError(message)),
    ];
    cleanupRef.current = unsubs;

    try {
      await session.connect();
      setState(session.getState());
      const tok = session.getSessionToken();
      if (tok) setSessionToken(tok);
    } catch (e) {
      setError(e?.message || String(e));
      setState("error");
      for (const fn of cleanupRef.current) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
      cleanupRef.current = [];
      sessionRef.current?.disconnect();
      sessionRef.current = null;
    }
  }, [disconnect]);

  useEffect(() => {
    if (!enabled) {
      disconnect();
      return undefined;
    }
    void connect();
    return () => disconnect();
    // Only (re)connect when the user toggles live sync — not on every theme edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  useEffect(() => {
    if (!enabled || !hasPeer || !sessionRef.current) return undefined;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      const s = sessionRef.current;
      if (s?.hasPeers?.()) {
        s.sync(buildThemeBeamPayload(themeJSON));
      }
    }, DEBOUNCE_MS);
    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [themeJSON, enabled, hasPeer]);

  return {
    state,
    sessionToken,
    hasPeer,
    error,
    disconnect,
    reconnect: connect,
  };
}
