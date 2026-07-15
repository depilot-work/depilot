"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

// App-level mode: same contract calls, different UI depth. Internal keys stay "retail"/"advanced"
// (persisted in localStorage; ?mode=advanced in the URL overrides on load) — the "retail" mode is
// shown to users as "Lite" (see ModeSwitch).
export type UiMode = "retail" | "advanced";

const ModeContext = createContext<{
  mode: UiMode;
  setMode: (m: UiMode) => void;
  toggle: () => void;
}>({ mode: "retail", setMode: () => {}, toggle: () => {} });

const STORAGE_KEY = "stablelp.uiMode";

export function ModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<UiMode>("retail");

  // Read the persisted/URL mode after mount. Client-only (window), so this can't be a lazy
  // useState initializer without a hydration mismatch — the effect + setState is the SSR-safe form.
  /* eslint-disable react-hooks/set-state-in-effect -- SSR-safe one-shot init from URL/localStorage */
  useEffect(() => {
    const url = new URLSearchParams(window.location.search).get("mode");
    if (url === "advanced" || url === "retail") {
      setModeState(url);
      return;
    }
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "advanced" || stored === "retail") setModeState(stored);
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const setMode = (m: UiMode) => {
    setModeState(m);
    window.localStorage.setItem(STORAGE_KEY, m);
  };

  return (
    <ModeContext.Provider
      value={{ mode, setMode, toggle: () => setMode(mode === "retail" ? "advanced" : "retail") }}
    >
      {children}
    </ModeContext.Provider>
  );
}

export const useMode = () => useContext(ModeContext);
