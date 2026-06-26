"use client";

import { useState } from "react";

// Render the manager's on-chain NFT artwork (a data: image URI). Renders nothing when there's no
// image or it fails to load. The SVG data URI is browser-sandboxed inside <img>.
export function ManagerNft({ image, name, size = 56 }: { image?: string; name?: string; size?: number }) {
  const [broken, setBroken] = useState(false);
  if (!image || broken) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={image}
      alt={name ?? "manager NFT"}
      title={name}
      width={size}
      height={size}
      className="shrink-0 rounded-lg border border-border bg-panel-2"
      style={{ width: size, height: size }}
      onError={() => setBroken(true)}
    />
  );
}
