"use client";

import { useEffect } from "react";
import { gtmScriptUrl, scheduleGtm } from "@/lib/gtmLoader";

// Loads gtm.js late (see src/lib/gtmLoader.ts). The dataLayer bootstrap is rendered inline by the root
// layout, so events pushed before this runs are queued, not lost.
export function DeferredGtm({ gtmId }: { gtmId: string }) {
  useEffect(() => {
    return scheduleGtm(gtmScriptUrl(gtmId));
  }, [gtmId]);
  return null;
}
