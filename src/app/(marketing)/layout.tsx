import { SiteShell } from "@/components/SiteShell";
import { AppPrefetch } from "@/components/AppPrefetch";

// Landing and /agents: server-rendered shell without the wallet providers (task_178). Same root layout
// as the app, so "Open the app" is still a client-side navigation. Their links to /app do not prefetch
// on their own; AppPrefetch warms it once the page has painted.
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <SiteShell>
      <AppPrefetch />
      {children}
    </SiteShell>
  );
}
