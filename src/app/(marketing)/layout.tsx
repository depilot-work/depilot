import { SiteShell } from "@/components/SiteShell";
import { APP_URL } from "@config/app";

// Landing and /agents: server-rendered shell without the wallet providers (task_178). The wallet app lives
// on its own origin (task_309), so a router prefetch of /app here only hit the 308 to APP_URL and was
// blocked by CORS (task_324). Instead the browser opens the connection to the app host early; React hoists
// the <link> into <head>.
export default function MarketingLayout({ children }: { children: React.ReactNode }) {
  return (
    <SiteShell>
      <link rel="preconnect" href={APP_URL} />
      {children}
    </SiteShell>
  );
}
