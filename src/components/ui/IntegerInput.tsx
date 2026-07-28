"use client";

import { useState } from "react";

// Text field for a signed integer (ticks, tick spacing, fee) that never emits a non-integer.
//
// The naive `onChange={(e) => onChange(Number(e.target.value))}` is a trap for any field that can
// hold a negative number: real tick values are negative (ETH/USDC sits near -200 000), and the
// moment the user types the leading "-" the value is `Number("-") === NaN`. That NaN lands in state,
// flows into a PoolConfig, and viem throws `RangeError: The number NaN cannot be converted to a
// BigInt` while encoding int24 — from inside a render, so the page dies rather than the field.
//
// So the raw text lives here and the parent only ever hears about complete integers. Intermediate
// states ("", "-") are legal to type and simply produce no callback.
export function IntegerInput({
  value,
  onChange,
  className,
  placeholder,
  "aria-label": ariaLabel,
}: {
  value: number;
  onChange: (v: number) => void;
  className?: string;
  placeholder?: string;
  "aria-label"?: string;
}) {
  const [text, setText] = useState(() => String(value));

  // Follow programmatic changes (e.g. a range re-centered once the live tick loads) without fighting
  // the typist. React's "adjust state when a prop changes" pattern — during render, not in an effect,
  // so there is no cascading re-render: https://react.dev/learn/you-might-not-need-an-effect
  const [lastValue, setLastValue] = useState(value);
  if (value !== lastValue) {
    setLastValue(value);
    setText(String(value));
  }

  return (
    <input
      className={className}
      value={text}
      placeholder={placeholder}
      aria-label={ariaLabel}
      inputMode="numeric"
      onChange={(e) => {
        const next = e.target.value;
        // Allow the empty string and a lone "-" so a negative number can be typed at all.
        if (!/^-?\d*$/.test(next)) return;
        setText(next);
        const n = Number(next);
        if (next !== "" && next !== "-" && Number.isInteger(n)) onChange(n);
      }}
      onBlur={() => {
        // Leaving the field half-typed restores the last committed value — no NaN, no empty state.
        if (text === "" || text === "-") setText(String(value));
      }}
    />
  );
}
