"use client";

import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";

// Centered overlay modal: backdrop blur, click-outside + Esc close, rise animation.
//
// The panel is capped at the viewport (minus the overlay's p-4) and scrolls inside itself. It used to
// grow with its content inside a `sm:items-center` overlay, and a flex-centered child taller than its
// scroll container overflows upward, into space no scrollbar reaches: the top of a long modal (in the
// create wizard: the header, the steps and the available-pools list) was cut off for good (task_186).
//
// `!m-0` on the overlay: callers render a modal inline, as a sibling inside `space-y-*` stacks, and
// `.space-y-6 > * ~ *` hands it a margin-top. On a fixed `inset-0` box that margin shifts the top
// edge down — the overlay began 24px below the viewport top and ended 24px short of a full height.
//
// Portalled to <body>: a `fixed` box is positioned against the nearest ancestor with a backdrop-filter,
// filter or transform, not the viewport. The sticky header is `backdrop-blur`, so the address menu's
// EIP-7702 dialog (task_253) got an "inset-0" the size of the header, and the page below covered it.
export function Modal({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[80] !m-0 flex items-start justify-center overflow-y-auto bg-[rgba(5,7,10,.7)] p-4 backdrop-blur-[6px] sm:items-center"
      onClick={onClose}
    >
      <div
        className="max-h-[calc(100dvh-2rem)] w-full max-w-[560px] overflow-y-auto overscroll-contain rounded-[22px] border border-line2 bg-s1 shadow-[0_30px_80px_-20px_rgba(0,0,0,.7)]"
        style={{ animation: "uRise .25s ease both" }}
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
