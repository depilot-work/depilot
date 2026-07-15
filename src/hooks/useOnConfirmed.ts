"use client";

import { useEffect, useRef } from "react";

// Fire `cb` exactly once each time `ready` transitions false → true — the post-tx confirmation
// pattern (e.g. `useOnConfirmed(hook.isConfirmed, () => { toast(); refetch(); })`). Re-arms when
// `ready` goes back to false, so the next transaction fires again. `cb` always sees the latest
// closure (kept in a ref), so call sites need no exhaustive-deps disable.
export function useOnConfirmed(ready: boolean, cb: () => void): void {
  const cbRef = useRef(cb);
  const fired = useRef(false);

  // Keep the ref pointing at the latest callback. Updated in an effect (not during render) so the
  // ready-transition effect below — declared after, so it runs after this one on each commit —
  // always invokes the current closure.
  useEffect(() => {
    cbRef.current = cb;
  });

  useEffect(() => {
    if (ready && !fired.current) {
      fired.current = true;
      cbRef.current();
    } else if (!ready) {
      fired.current = false;
    }
  }, [ready]);
}
