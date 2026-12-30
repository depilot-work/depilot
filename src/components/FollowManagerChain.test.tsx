import { describe, it, expect, vi, beforeEach } from "vitest";
import { type ReactNode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider, createConfig, http, type Config, type Transport } from "wagmi";
import { connect } from "wagmi/actions";
import { mock } from "wagmi/connectors";
import { SUPPORTED_CHAINS, type SupportedChainId } from "@config/chains";
import { NetworkSelector } from "@/components/NetworkSelector";
import { FollowManagerChain } from "@/components/FollowManagerChain";
import type { wagmiConfig } from "@/lib/wagmi";

// The manager layout pulls in server-only metadata helpers; nothing in the default export calls them.
vi.mock("@/lib/server/managerMeta", () => ({ getManagerMeta: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/manager/42161/0x5bade790684b189febcdb4f097139cc3a1d78918",
  useSearchParams: () => new URLSearchParams(),
}));

const ACCOUNT = "0x1111111111111111111111111111111111111111";

function makeConfig(withMock = false) {
  const transports = Object.fromEntries(
    SUPPORTED_CHAINS.map((c) => [c.id, http("http://127.0.0.1:1/unused")]),
  ) as Record<SupportedChainId, Transport>;
  return createConfig({
    chains: SUPPORTED_CHAINS,
    connectors: withMock ? [mock({ accounts: [ACCOUNT], features: { reconnect: true } })] : [],
    transports,
    // Default storage = jsdom's localStorage, as in the browser: wagmi rehydrates the persisted chain
    // after child effects have run, which is exactly the race FollowManagerChain must survive.
    ssr: true,
  });
}

beforeEach(() => localStorage.clear());

// Same chains/transports shape as the app's registered config; only the connector list differs.
type AppConfig = typeof wagmiConfig;

function Providers({ config, children }: { config: Config; children: ReactNode }) {
  return (
    <WagmiProvider config={config as unknown as AppConfig}>
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}

const picker = () => screen.getAllByRole("button")[0];

describe("FollowManagerChain (task_330)", () => {
  it("the default no-wallet chain is the testnet — the reason this exists", () => {
    render(
      <Providers config={makeConfig()}>
        <NetworkSelector />
      </Providers>,
    );
    expect(picker().getAttribute("aria-label")).toBe("Unichain Sepolia");
  });

  it("with no wallet, the header picker shows the manager's chain", async () => {
    const config = makeConfig();
    render(
      <Providers config={config}>
        <NetworkSelector />
        <FollowManagerChain chainId={42161} />
      </Providers>,
    );
    await waitFor(() => expect(picker().getAttribute("aria-label")).toBe("Arbitrum One"));
    expect(config.state.chainId).toBe(42161);
  });

  it("wins over a chain persisted from an earlier visit (rehydrated after mount)", async () => {
    // createConfig writes its initial state to storage, so plant the "earlier visit" afterwards —
    // the Hydrate effect then rehydrates chainId 8453 *after* FollowManagerChain's first effect.
    const config = makeConfig();
    localStorage.setItem(
      "wagmi.store",
      JSON.stringify({ state: { connections: { __type: "Map", value: [] }, chainId: 8453, current: null }, version: 2 }),
    );
    render(
      <Providers config={config}>
        <NetworkSelector />
        <FollowManagerChain chainId={42161} />
      </Providers>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    await waitFor(() => expect(picker().getAttribute("aria-label")).toBe("Arbitrum One"));
    expect(config.state.chainId).toBe(42161);
  });

  it("a disconnected render of the manager layout for 42161 shows Arbitrum in the picker", async () => {
    const { default: ManagerInstanceLayout } = await import("@/app/(app)/manager/[chainId]/[address]/layout");
    const tree = await ManagerInstanceLayout({
      children: <div>body</div>,
      params: Promise.resolve({ chainId: "42161", address: "0x5bade790684b189febcdb4f097139cc3a1d78918" }),
    });
    render(
      <Providers config={makeConfig()}>
        <NetworkSelector />
        {tree}
      </Providers>,
    );
    await waitFor(() => expect(picker().getAttribute("aria-label")).toBe("Arbitrum One"));
  });

  it("with a connected wallet, the wallet's chain stays and the wallet is not asked to switch", async () => {
    const config = makeConfig(true);
    const connector = config.connectors[0];
    const switchSpy = vi.spyOn(connector, "switchChain");
    render(
      <Providers config={config}>
        <NetworkSelector />
        <FollowManagerChain chainId={42161} />
      </Providers>,
    );
    // Disconnected first: the picker follows the manager.
    await waitFor(() => expect(picker().getAttribute("aria-label")).toBe("Arbitrum One"));
    // Then the wallet connects on another chain: its chain wins and nothing asks it to switch.
    await act(async () => {
      await connect(config, { connector, chainId: 1301 });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(config.state.status).toBe("connected");
    expect(picker().getAttribute("aria-label")).toBe("Unichain Sepolia");
    expect(config.state.chainId).toBe(1301);
    expect(switchSpy).not.toHaveBeenCalled();
  });

  it("ignores a chain the app does not configure", async () => {
    const config = makeConfig();
    render(
      <Providers config={config}>
        <NetworkSelector />
        <FollowManagerChain chainId={999999} />
      </Providers>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(config.state.chainId).toBe(1301);
  });
});
