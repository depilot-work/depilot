import { SiteShell } from "@/components/SiteShell";

// Landing and /agents: server-rendered shell without the wallet providers (task_178). Same root layout
// as the app, so "Open the app" is still a client-side navigation.
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return <SiteShell>{children}</SiteShell>;
}
