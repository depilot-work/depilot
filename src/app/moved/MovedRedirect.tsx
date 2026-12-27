"use client";

import { useEffect } from "react";
import { APP_HOST, LEGACY_HOST, MIGRATE_HASH, MIGRATED_KEY_PREFIXES, appTargetFor } from "@/lib/hostRouting";

function packLocalSettings(): string {
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && MIGRATED_KEY_PREFIXES.some((p) => k.startsWith(p))) out[k] = localStorage.getItem(k) ?? "";
    }
  } catch {
    // Storage blocked: move without settings.
  }
  if (Object.keys(out).length === 0) return "";
  const bytes = new TextEncoder().encode(JSON.stringify(out));
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function MovedRedirect() {
  useEffect(() => {
    const url = appTargetFor(window.location.pathname, window.location.search);
    // Only the old host packs and leaves; anywhere else /moved is just a page with a link.
    if (window.location.hostname !== LEGACY_HOST) return;
    const packed = packLocalSettings();
    window.location.replace(packed ? `${url}${MIGRATE_HASH}${packed}` : url);
  }, []);
  return (
    <a href={`https://${APP_HOST}/`} className="btn-accent self-start">
      Open app.depilot.work
    </a>
  );
}
