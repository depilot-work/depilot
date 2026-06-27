import type { ReactNode } from "react";

type Tone = "info" | "warn" | "danger";

const TONE: Record<Tone, string> = {
  info: "border-line bg-s1 text-tx2",
  warn: "border-[rgba(255,199,107,.28)] bg-[rgba(255,199,107,.08)] text-tx2",
  danger: "border-[rgba(255,122,122,.30)] bg-[rgba(255,122,122,.08)] text-tx2",
};

// Calm inline notice — used in place of raw error strings.
export function Notice({
  tone = "info",
  title,
  children,
  action,
}: {
  tone?: Tone;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className={`flex items-center gap-3 rounded-[14px] border px-4 py-3.5 text-[13px] ${TONE[tone]}`}>
      <div className="min-w-0 flex-1">
        {title && <div className="font-semibold text-tx">{title}</div>}
        {children && <div className="mt-0.5 leading-relaxed">{children}</div>}
      </div>
      {action}
    </div>
  );
}
