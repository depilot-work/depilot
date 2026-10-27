import Link from "next/link";
import { SiteShell } from "@/components/SiteShell";

// 404 card. The root not-found renders outside both route groups, so it brings the marketing header;
// the app group's own not-found keeps the app header for notFound() thrown under /manager or /pool.
export function NotFoundCard() {
  return (
    <div className="mx-auto max-w-[560px] space-y-5 py-16 text-center">
      <div className="font-display text-[64px] font-bold leading-none text-accent">404</div>
      <h1 className="font-display text-[22px] font-semibold">Page not found</h1>
      <p className="text-[13.5px] leading-relaxed text-tx2">
        This page doesn&apos;t exist or has moved. Check the address, or head back home.
      </p>
      <div>
        <Link href="/" className="btn-accent">
          Back home
        </Link>
      </div>
    </div>
  );
}

export default function NotFound() {
  return (
    <SiteShell>
      <NotFoundCard />
    </SiteShell>
  );
}
