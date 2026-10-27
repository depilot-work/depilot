"use client";

import { ErrorCard } from "@/components/ErrorCard";
import { SiteShell } from "@/components/SiteShell";

// Root boundary: catches what a route group's own error.tsx cannot (a throw in the group layout).
export default function Error(props: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <SiteShell>
      <ErrorCard {...props} />
    </SiteShell>
  );
}
