"use client";

import { useEffect } from "react";
import { report } from "@/lib/report";
import Link from "next/link";
import { Notice } from "@/components/ui/Notice";

// The error boundary's card — catches render errors in pages so a throw shows a scoped, recoverable
// card inside the header/footer shell instead of white-screening the app. Mounted by each route
// group's error.tsx (inside its header) and by the root one (which brings a header of its own).
export function ErrorCard({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
    report(error, "boundary");
  }, [error]);

  return (
    <div className="mx-auto max-w-[560px] space-y-4 py-12">
      <Notice tone="danger" title="Something went wrong">
        An unexpected error occurred while loading this page. You can retry, or head back home.
      </Notice>
      <div className="flex gap-2">
        <button className="btn-accent" onClick={reset}>
          Try again
        </button>
        <Link href="/" className="btn">
          Back home
        </Link>
      </div>
    </div>
  );
}
