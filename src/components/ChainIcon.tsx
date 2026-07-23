"use client";

import { useState } from "react";
import { chainColor, chainLogo, chainShort } from "@config/chainMeta";

/** Chain brand mark; falls back to a colored circle with initials if the SVG is missing. */
export function ChainIcon({ id, size = 18 }: { id: number; size?: number }) {
  const [broken, setBroken] = useState(false);
  const logo = chainLogo(id);
  if (!logo || broken) {
    return (
      <span
        className="inline-flex shrink-0 items-center justify-center rounded-full text-[8px] font-bold text-white"
        style={{ width: size, height: size, background: chainColor(id) }}
      >
        {chainShort(id).slice(0, 2)}
      </span>
    );
  }
  // Chain logo (static /public asset or remote host) with an onError → letter-badge fallback; raw
  // <img> avoids next/image remote-domain config and lets the fallback fire.
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={logo} alt="" width={size} height={size} className="shrink-0 rounded-full" onError={() => setBroken(true)} />;
}
