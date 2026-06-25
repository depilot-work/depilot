"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

// App-level Retail <-> Advanced toggle. Same contract calls, different UI depth.
// Persisted in localStorage; ?mode=advanced in the URL overrides on load (for sharing).
export type UiMode = "retail" | "advanced";

const ModeContext = createContext<{
  mode: UiMode;
  setMode: (m: UiMode) => void;
  toggle: () => void;
}>({ mode: "retail", setMode: () => {}, toggle: () => {} });

const STORAGE_KEY = "stablelp.uiMode";

export function ModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<UiMode>("retail");

  useEffect(() => {
    const url = new URLSearchParams(window.location.search).get("mode");
    if (url === "advanced" || url === "retail") {
      setModeState(url);
      return;
    }
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "advanced" || stored === "retail") setModeState(stored);
  }, []);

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
