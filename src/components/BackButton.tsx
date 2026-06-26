"use client";

import { useRouter } from "next/navigation";

// "← Back": browser-back when there's history, else navigate to a sensible fallback. The pool/
// position cards open in a new tab (no history), so the fallback keeps the arrow useful there.
export function BackButton({ fallback = "/", label = "Back" }: { fallback?: string; label?: string }) {
  const router = useRouter();
  function back() {
    if (typeof window !== "undefined" && window.history.length > 1) router.back();
    else router.push(fallback);
  }
  return (
    <button onClick={back} className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
      <span aria-hidden>←</span> {label}
    </button>
  );
}
