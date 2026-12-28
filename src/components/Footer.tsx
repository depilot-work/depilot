import Link from "next/link";
import { APP_NAME, APP_URL, GITHUB_URL, OPERATOR_NAME, OPERATOR_URL, SITE_URL } from "@config/app";
import { GithubIcon } from "@/components/ui/Icon";
import { RelayerFooter } from "@/components/footer/RelayerFooter";
import { TreasuryFooter } from "@/components/footer/TreasuryFooter";

// Site footer (server-rendered on every page) — crawlable internal + external links, and since task_250
// the protocol's public addresses: each network's Treasury (static) and the relayer (fetched after paint,
// see RelayerFooter — so no page here becomes dynamic because of the footer).
// The same footer renders on depilot.work and app.depilot.work (task_324), so links to the site's pages
// and anchors carry SITE_URL and "App" carries APP_URL; "Home" stays "/", each host's own home.
export function Footer() {
  return (
    <footer className="mt-16 border-t border-line">
      <div className="mx-auto grid w-full max-w-[1160px] gap-6 px-7 pt-7 md:grid-cols-2 md:gap-10">
        <TreasuryFooter />
        <RelayerFooter />
      </div>
      <div className="mx-auto flex w-full max-w-[1160px] flex-wrap items-center justify-between gap-4 px-7 py-7 text-[12.5px] text-tx2">
        <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Link href="/" className="hover:text-tx">
            Home
          </Link>
          <Link href={`${SITE_URL}/#managers`} className="hover:text-tx">
            Stable &amp; Volatile
          </Link>
          <Link href={`${SITE_URL}/#how-it-works`} className="hover:text-tx">
            How it works
          </Link>
          <Link href={`${SITE_URL}/#chains`} className="hover:text-tx">
            Networks
          </Link>
          <Link href={`${SITE_URL}/#fees`} className="hover:text-tx">
            Fees &amp; security
          </Link>
          <Link href={`${SITE_URL}/strategies`} className="hover:text-tx">
            Strategies
          </Link>
          <Link href={`${SITE_URL}/agents`} className="hover:text-tx">
            AI agents
          </Link>
          <Link href={`${SITE_URL}/#faq`} className="hover:text-tx">
            FAQ
          </Link>
          <Link href={APP_URL} prefetch={false} className="hover:text-tx">
            App
          </Link>
          <Link href={`${SITE_URL}/privacy`} className="hover:text-tx">
            Privacy
          </Link>
          <Link href={`${SITE_URL}/terms`} className="hover:text-tx">
            Terms
          </Link>
        </nav>
        <div className="flex items-center gap-3.5">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Smart contracts on GitHub"
            title="Smart contracts on GitHub"
            className="text-tx3 transition hover:text-tx"
          >
            <GithubIcon size={18} />
          </a>
          <span>
            {APP_NAME} — operated by{" "}
            <a href={OPERATOR_URL} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
              {OPERATOR_NAME}
            </a>
          </span>
        </div>
      </div>
    </footer>
  );
}
