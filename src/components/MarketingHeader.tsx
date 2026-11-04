import Link from "next/link";
import { SiteBrand, headerClass } from "@/components/SiteBrand";

// Header of the landing and /agents (task_178): no Connect and no network picker, so these pages ship
// none of wagmi/viem/react-query. The wallet lives in the app, one click away.
export function MarketingHeader() {
  return (
    <header className={headerClass}>
      <SiteBrand />
      <nav aria-label="Main" className="flex items-center gap-3 sm:gap-5">
        <Link href="/strategies" className="text-[13px] text-tx2 hover:text-tx">
          Strategies
        </Link>
        <Link href="/app" prefetch={false} className="btn-accent">
          Open the app
        </Link>
      </nav>
    </header>
  );
}
