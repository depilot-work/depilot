"use client";

import { useCallback, useEffect, useState } from "react";
import { DEFAULT_FILTERS, FILTERS_STORAGE_KEY, parseFilters, type ManagerFilters } from "@/lib/managerFilter";

// The /app filter, remembered per browser. Same shape as ModeProvider: render the default first,
// then read localStorage after mount — a lazy initializer that touches `window` would render one
// thing on the server and another on the client.
export function useManagerFilters() {
  const [filters, setFilters] = useState<ManagerFilters>(DEFAULT_FILTERS);

  /* eslint-disable react-hooks/set-state-in-effect -- SSR-safe one-shot init from localStorage */
  useEffect(() => {
    try {
      setFilters(parseFilters(window.localStorage.getItem(FILTERS_STORAGE_KEY)));
    } catch {
      // Storage blocked (private mode, disabled site data): the session just starts from the default.
    }
  }, []);
  /* eslint-enable react-hooks/set-state-in-effect */

  const update = useCallback((patch: Partial<ManagerFilters>) => {
    setFilters((prev) => {
      const next = { ...prev, ...patch };
      try {
        window.localStorage.setItem(FILTERS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Not persisted, still applied.
      }
      return next;
    });
  }, []);

  const setChain = useCallback((chainId: number | null) => update({ chainId }), [update]);
  const setHideDust = useCallback((hideDust: boolean) => update({ hideDust }), [update]);

  return { filters, setChain, setHideDust };
}
