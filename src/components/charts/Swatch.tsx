// A small colour chip that sits beside a label.
//
// This is the whole reason chart labels can stay in text tokens (tx/tx2/tx3) instead of wearing their
// series colour: identity comes from the mark next to the text, never from tinting the text itself.
// The brand hues are light and high-chroma — #34E3AC as 11px body text on #0A0C10 is legible but
// reads as a link, and #9AA4B2 as a "label" is indistinguishable from the muted text around it.
export function Swatch({ color, className = "" }: { color: string; className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block h-2 w-2 shrink-0 rounded-[2px] align-[0.5px] ${className}`}
      style={{ background: color }}
    />
  );
}
