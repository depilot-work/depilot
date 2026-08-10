"use client";

import { useEffect, useState, type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { wagmiConfig } from "@/lib/wagmi";
import { ModeProvider } from "@/mode/ModeProvider";
import { ToastProvider } from "@/components/ui/Toast";
import { installGlobalReporting } from "@/lib/report";

// TanStack Query's own defaults are tuned for cheap REST: staleTime 0, refetchOnWindowFocus true,
// retry 3. Against a JSON-RPC proxy that is wrong on every count — alt-tabbing back to the app
// re-issued the whole read graph, and only 13 of ~36 read hooks set a staleTime of their own. 30s is
// well under the cadence at which any of this data actually changes (a block, a subgraph refresh),
// and the hooks that need to be fresher still override it locally. One retry, not three: an RPC that
// failed twice is not going to succeed on the third attempt inside the same interaction.
const queryDefaults = {
  queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
};

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: queryDefaults }));

  // Window-level listeners, mounted once here rather than per page: a throw outside render and an
  // unawaited rejection — most wallet and RPC failures — reach no React boundary at all.
  useEffect(() => installGlobalReporting(), []);

  return (
    <WagmiProvider config={wagmiConfig}>
      <QueryClientProvider client={queryClient}>
        <ModeProvider>
          <ToastProvider>{children}</ToastProvider>
        </ModeProvider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
