"use client";

import { useEffect } from "react";
import { APP_HOST, LEGACY_HOST, MIGRATE_HASH, MIGRATED_KEY_PREFIXES } from "@/lib/hostRouting";

// The receiving half of the move from unisafe.envelop.is (task_310): /moved on the old host packs this
// app's localStorage into the URL fragment; here, on the app host, it is unpacked once. Only our own
// keys are taken, a key the visitor already has here is never overwritten, and only a page reached from
// the old host is trusted. Then the fragment is dropped and the page reloads so every provider reads
// the restored settings.
export function MigrateFromLegacy() {
  useEffect(() => {
    if (window.location.hostname !== APP_HOST || !window.location.hash.startsWith(MIGRATE_HASH)) return;
    const packed = window.location.hash.slice(MIGRATE_HASH.length);
    history.replaceState(null, "", window.location.pathname + window.location.search);
    let fromLegacy = false;
    try {
      fromLegacy = new URL(document.referrer).hostname === LEGACY_HOST;
    } catch {
      fromLegacy = false;
    }
    if (!fromLegacy) return;
    let wrote = false;
    try {
      const b64 = packed.replace(/-/g, "+").replace(/_/g, "/");
      const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
      const data = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))) as Record<string, unknown>;
      for (const [k, v] of Object.entries(data)) {
        if (typeof v !== "string" || !MIGRATED_KEY_PREFIXES.some((p) => k.startsWith(p))) continue;
        if (localStorage.getItem(k) !== null) continue;
        localStorage.setItem(k, v);
        wrote = true;
      }
    } catch {
      return;
    }
    if (wrote) window.location.reload();
  }, []);
  return null;
}
