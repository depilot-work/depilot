import type { Metadata } from "next";
import { MovedRedirect } from "./MovedRedirect";

// The old host's wallet pages land here (task_310, src/lib/hostRouting.ts). The browser still shows the
// old URL; the client part reads it, packs this app's localStorage into the URL fragment (which never
// reaches a server) and goes to the same page on app.depilot.work, where MigrateFromLegacy unpacks it.
export const metadata: Metadata = {
  title: "Depilot has moved to depilot.work",
  robots: { index: false, follow: false },
};

export default function MovedPage() {
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-xl flex-col justify-center gap-4 px-6 py-16">
      <h1 className="font-display text-[28px] font-semibold tracking-[-.02em]">unisafe is now Depilot</h1>
      <p className="text-tx2">The app has moved to app.depilot.work. Taking you there with your settings…</p>
      <MovedRedirect />
    </main>
  );
}
