import Link from "next/link";
import { SiteBrand, headerClass } from "@/components/SiteBrand";
import { MarketingNavLink } from "@/components/MarketingNavLink";
import { AgentIcon, StrategyIcon } from "@/components/ui/Icon";

// Header of the landing, /strategies and /agents (task_178): no Connect and no network picker, so these
// pages ship none of wagmi/viem/react-query. The wallet lives in the app, one click away.
// Two secondary buttons before the primary one (task_223): the strategy shelf and the agent page.
export function MarketingHeader() {
  return (
    <header className={headerClass}>
      <SiteBrand />
      <nav aria-label="Main" className="flex items-center gap-1.5 sm:gap-2">
        <MarketingNavLink href="/strategies" label="Strategies" icon={<StrategyIcon size={16} />} />
        <MarketingNavLink href="/agents" label="AI Agents" icon={<AgentIcon size={16} />} />
        <Link href="/app" prefetch={false} className="btn-accent ml-1 h-10 !py-0">
          Open the app
        </Link>
      </nav>
    </header>
  );
}
