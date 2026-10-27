import { MarketingHeader } from "@/components/MarketingHeader";

// Header + <main> for pages rendered outside the route groups (root not-found and error): they get
// the marketing header, which needs no wallet providers.
export function SiteShell({ children }: { children: React.ReactNode }) {
  return (
    <>
      <MarketingHeader />
      <main id="main" className="mx-auto w-full max-w-[1160px] flex-1 px-7 py-12">
        {children}
      </main>
    </>
  );
}
