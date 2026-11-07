"use client";

import { useCallback, useSyncExternalStore } from "react";
import { BINDINGS_KEY, parseBindings, readBindings, writeBindings, type StrategyBinding } from "@/lib/strategyBinding";

// localStorage-backed strategy bindings (task_231), shared by every component on the page and kept in
// step across tabs. The snapshot is the raw string, so React compares it cheaply; parsing is per call.

const EVENT = "unisafe:strategy-bindings";
const storage = () => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

function subscribe(cb: () => void) {
  const onStorage = (e: StorageEvent) => e.key === BINDINGS_KEY && cb();
  window.addEventListener("storage", onStorage);
  window.addEventListener(EVENT, cb);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(EVENT, cb);
  };
}

const snapshot = () => {
  try {
    return storage()?.getItem(BINDINGS_KEY) ?? "";
  } catch {
    return "";
  }
};

export function useStrategyBindings(): {
  bindings: StrategyBinding[];
  update: (f: (list: StrategyBinding[]) => StrategyBinding[]) => void;
} {
  const raw = useSyncExternalStore(subscribe, snapshot, () => "");
  const update = useCallback((f: (list: StrategyBinding[]) => StrategyBinding[]) => {
    const s = storage();
    if (writeBindings(s, f(readBindings(s)))) window.dispatchEvent(new Event(EVENT));
  }, []);
  return { bindings: parseBindings(raw), update };
}
