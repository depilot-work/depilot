"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The one-shot highlight an allocate row shows when Optimize fills it.
 *
 * `false → rAF(true)` is what restarts the CSS animation on a repeat click — setting the same value
 * again would not re-trigger it. The mount guard keeps the flash from firing on first render, and
 * only rows Optimize actually filled (a positive value) light up.
 *
 * AllocRow and VolatileAllocRow each had this verbatim, down to the two eslint-disable comments; the
 * volatile copy's comment said "copied from AllocRow" outright.
 *
 * @param optimizeRun increments on each Optimize click
 * @param value the row's current USD input — no flash unless Optimize put something in it
 */
export function useFillFlash(optimizeRun: number, value: string): boolean {
  const [flash, setFlash] = useState(false);
  const mounted = useRef(false);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (!(Number(value) > 0)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restarting the one-shot highlight is the effect's purpose
    setFlash(false);
    const raf = requestAnimationFrame(() => setFlash(true));
    const t = setTimeout(() => setFlash(false), 1200);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(t);
    };
    // Deliberately keyed on optimizeRun alone: `value` decides WHETHER to flash, not when. Including
    // it would re-fire the highlight on every keystroke in the amount field.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [optimizeRun]);

  return flash;
}
