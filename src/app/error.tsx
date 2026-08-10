"use client";

import { useEffect } from "react";
import { report } from "@/lib/report";
import Link from "next/link";
import { Notice } from "@/components/ui/Notice";

// Root error boundary — catches render errors in pages so a throw shows a scoped, recoverable card
// inside the header/footer shell instead of white-screening the app.
export default function Error({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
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
