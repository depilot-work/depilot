"use client";

import { type ReactNode } from "react";
import { WagmiProvider } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { wagmiConfig } from "@/lib/wagmi";
import { ModeProvider } from "@/mode/ModeProvider";
import { ToastProvider } from "@/components/ui/Toast";

// TanStack Query's own defaults are tuned for cheap REST: staleTime 0, refetchOnWindowFocus true,
// retry 3. Against a JSON-RPC proxy that is wrong on every count — alt-tabbing back to the app
// re-issued the whole read graph, and only 13 of ~36 read hooks set a staleTime of their own. 30s is
// well under the cadence at which any of this data actually changes (a block, a subgraph refresh),
// and the hooks that need to be fresher still override it locally. One retry, not three: an RPC that
// failed twice is not going to succeed on the third attempt inside the same interaction.
const queryDefaults = {
  queries: { staleTime: 30_000, refetchOnWindowFocus: false, retry: 1 },
};

// One client per browser tab, not per mount: the providers live in the (app) route group layout
// (task_178), which unmounts on a trip to the landing page — the read cache must survive /app → / → /app.
// On the server a fresh one per render, so requests never share data (TanStack's getQueryClient pattern).
let browserClient: QueryClient | undefined;
function getQueryClient() {
  if (typeof window === "undefined") return new QueryClient({ defaultOptions: queryDefaults });
  return (browserClient ??= new QueryClient({ defaultOptions: queryDefaults }));
}

export function Providers({ children }: { children: ReactNode }) {
  const queryClient = getQueryClient();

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
