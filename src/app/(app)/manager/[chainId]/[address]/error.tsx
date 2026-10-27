"use client";

import { useEffect } from "react";
import { report } from "@/lib/report";
import Link from "next/link";
import { Notice } from "@/components/ui/Notice";

// Scoped error boundary for the manager subtree (portfolio + allocate/deposit/withdraw/operators) —
// the transactional pages most likely to throw. Keeps the shell + nav; offers retry / back to list.
export default function ManagerError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
    report(error, "boundary");
  }, [error]);

  return (
    <div className="mx-auto max-w-[560px] space-y-4 py-12">
      <Notice tone="danger" title="Couldn’t load this manager">
        Something went wrong reading this manager. Retry, or go back to your managers.
      </Notice>
      <div className="flex gap-2">
        <button className="btn-accent" onClick={reset}>
          Try again
        </button>
        <Link href="/app" className="btn">
          All managers
        </Link>
      </div>
    </div>
  );
}
