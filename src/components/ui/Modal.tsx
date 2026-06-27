"use client";

import { useEffect, type ReactNode } from "react";

// Centered overlay modal: backdrop blur, click-outside + Esc close, rise animation.
export function Modal({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[80] flex items-start justify-center overflow-y-auto bg-[rgba(5,7,10,.7)] p-4 backdrop-blur-[6px] sm:items-center"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[560px] rounded-[22px] border border-line2 bg-s1 shadow-[0_30px_80px_-20px_rgba(0,0,0,.7)]"
        style={{ animation: "uRise .25s ease both" }}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}
