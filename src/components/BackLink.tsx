import Link from "next/link";

// Fixed "← all managers" link back to the manager list. Distinct from BackButton
// (history-back): the manager deep pages intentionally jump straight to the list.
export function BackLink() {
  return (
    <Link href="/app" className="text-[12.5px] text-tx2 hover:text-tx">
      ← all managers
    </Link>
  );
}
