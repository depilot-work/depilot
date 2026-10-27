import { Providers } from "./providers";
import { Header } from "@/components/Header";

// Everything that talks to a wallet or the chain: /app, /manager, /pool. The wallet stack is mounted
// here and not in the root layout, so the marketing pages do not download it (task_178).
export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <Providers>
      <Header />
      <main id="main" className="mx-auto w-full max-w-[1160px] flex-1 px-7 py-12">
        {children}
      </main>
    </Providers>
  );
}
