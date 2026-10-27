import Link from "next/link";
import Image from "next/image";
import { APP_NAME, APP_TAGLINE, APP_VERSION } from "@config/app";

// The header shell both headers share: the app's (wallet, network) and the marketing pages' (no
// wallet stack at all — task_178). No hooks here, so it renders on the server for the marketing one.
export const headerClass =
  "sticky top-0 z-40 flex items-center justify-between gap-3 border-b border-line bg-[rgba(10,12,16,.78)] px-4 py-4 sm:gap-6 sm:px-7 backdrop-blur-[14px]";

export function SiteBrand() {
  return (
    <Link href="/" className="flex items-center gap-2.5">
      {/* Local /public logo — unoptimized: SVG is already a vector (skips the optimizer + its SVG guard). */}
      <Image src="/envelop.svg" alt="Envelop" width={34} height={34} className="h-[34px] w-[34px]" unoptimized />
      <div className="leading-tight">
        <div className="flex items-center gap-2">
          <span className="font-display text-[17px] font-bold text-accent">{APP_NAME}</span>
          <span className="num hidden rounded-full border border-line2 px-1.5 py-0.5 text-[10px] text-tx2 sm:inline">
            v{APP_VERSION}
          </span>
        </div>
        <span className="hidden text-[12.5px] text-tx2 sm:block">{APP_TAGLINE}</span>
      </div>
    </Link>
  );
}
