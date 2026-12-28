import { useCallback, useSyncExternalStore } from "react";

// Whether the manager page's "Result" card is folded (task_325). One choice for every manager, kept in
// localStorage under the app's prefix so it moves with the visitor between hosts (task_310). Read
// through useSyncExternalStore: the server renders it open, the browser then shows the stored choice
// without a hydration mismatch, and other tabs follow a change.

export const RESULT_COLLAPSED_KEY = "stablelp.resultCollapsed";

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key === RESULT_COLLAPSED_KEY) l();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
}

function read(): boolean {
  try {
    return window.localStorage.getItem(RESULT_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function useResultCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(subscribe, read, () => false);
  const toggle = useCallback(() => {
    try {
      if (read()) window.localStorage.removeItem(RESULT_COLLAPSED_KEY);
      else window.localStorage.setItem(RESULT_COLLAPSED_KEY, "1");
    } catch {
      // Storage refused (private mode, quota): the choice just does not stick.
    }
    emit();
  }, []);
  return [collapsed, toggle];
}
