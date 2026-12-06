import type { Account, Address } from "viem";
import { makeClients, makeWalletClient, type Clients } from "./chain.js";
import { resolveAddresses, type ChainAddresses } from "./addresses.js";
import { requireChainConfig, resolveRpcFallback, resolveRpcUrl, type ChainConfig, type McpConfig } from "./config.js";
import { IntentStore } from "./intents.js";
import { redactUrls } from "./json.js";
import { PolicyGuard } from "./policy.js";
import { Reader } from "./reads.js";
import { checkOperatorAuthorized, type OperatorStatus } from "./signer.js";
import { Writer } from "./write.js";
import type { EngineStore } from "./engine.store.js";
import { describeSource, nativeBalance, writeState, type WalletBalance, type WalletSource } from "./wallet.js";

// One process serves every configured chain. Per-chain state (clients, reader, writer, policy) is built
// LAZILY on first use, so a chain with a broken RPC URL cannot stop the others from working — the error
// surfaces on the tool call that actually needed it. The signing wallet is shared: it is the same EOA
// on every chain, and a wallet switch rebuilds the signer inside every already-initialized chain.
//
// The wallet is optional (task_129). A fresh install has none, and reading a manager, a position or a
// pool price needs only a public client — refusing those with "No operator wallet" made a new user's
// first read an error. Signing tools still require one: the server checks before propose/execute, and
// the Writer refuses on its own as a backstop.
export type ChainRuntime = {
  chain: ChainConfig;
  addrs: ChainAddresses;
  clients: Clients;
  reader: Reader;
  writer: Writer;
  policy: PolicyGuard;
  /** Cached operator authorization per manager; refreshed on a wallet switch or on demand. */
  authStatus: OperatorStatus[];
};

export class Runtime {
  private chains = new Map<number, ChainRuntime>();
  readonly store = new IntentStore();
  account: Account | null;
  source: WalletSource | null;

  constructor(
    readonly cfg: McpConfig,
    account: Account | null,
    source: WalletSource | null,
    /** Shared on-disk budget, journal and send lock (task_200); absent = per-process memory only. */
    readonly engine?: EngineStore,
  ) {
    this.account = account;
    this.source = source;
  }

  get chainIds(): number[] {
    return Object.keys(this.cfg.chains)
      .map(Number)
      .sort((a, b) => a - b);
  }

  /** Initialized chains only — used by callers that must not trigger an RPC connection. */
  get initialized(): ChainRuntime[] {
    return [...this.chains.values()];
  }

  /** Build (or fetch) the runtime for one chain. Throws with a fixable message on RPC/address gaps. */
  async get(chainId: number): Promise<ChainRuntime> {
    const existing = this.chains.get(chainId);
    if (existing) return existing;

    const chain = requireChainConfig(this.cfg, chainId);
    const addrs = resolveAddresses(chain);
    const rpcUrl = resolveRpcUrl(chain);
    const clients = makeClients(chainId, rpcUrl, this.account, chain.nativeSymbol, resolveRpcFallback(chain, rpcUrl));
    const reader = new Reader(clients.publicClient, chainId, addrs);
    const policy = new PolicyGuard(chain, this.engine?.opWindow(chainId));
    const writer = new Writer(clients, reader, chain, this.store, policy, this.engine?.sendGuard());

    const runtime: ChainRuntime = { chain, addrs, clients, reader, writer, policy, authStatus: [] };
    this.chains.set(chainId, runtime);
    runtime.authStatus = await this.refreshAuth(runtime);
    return runtime;
  }

  private async refreshAuth(runtime: ChainRuntime): Promise<OperatorStatus[]> {
    if (runtime.chain.managers.length === 0 || !this.account) return [];
    return checkOperatorAuthorized(runtime.clients.publicClient, this.account.address, runtime.chain.managers);
  }

  async balance(chainId: number): Promise<WalletBalance | undefined> {
    if (!this.account) return undefined;
    const { clients } = await this.get(chainId);
    return nativeBalance(clients.publicClient, this.account.address, clients.chain.nativeCurrency.symbol);
  }

  /**
   * Hot-swap the signing wallet across every chain: rebuild each initialized wallet client in place (the
   * Writer reads its account through `clients.walletClient.account`), drop every pending intent — they
   * were simulated from the old operator — re-check on-chain authorization, and persist the choice so a
   * restart comes back on the same wallet. Rate limiters are deliberately NOT reset: the ops/hour budget
   * belongs to the server, otherwise switching wallets would be a way around it.
   */
  async switchTo(next: Account, nextSource: WalletSource) {
    const previous = this.account && this.source ? { address: this.account.address, source: describeSource(this.source) } : null;
    this.account = next;
    this.source = nextSource;

    for (const runtime of this.chains.values()) {
      const rpcUrl = resolveRpcUrl(runtime.chain);
      runtime.clients.walletClient = makeWalletClient(runtime.clients.chain, rpcUrl, next, resolveRpcFallback(runtime.chain, rpcUrl));
    }
    const intentsCleared = this.store.clear();
    for (const runtime of this.chains.values()) {
      runtime.authStatus = await this.refreshAuth(runtime);
    }
    if (nextSource.kind === "keystore") writeState(this.cfg, nextSource.file, next.address);

    return {
      previous,
      active: { address: next.address, source: describeSource(nextSource) },
      intentsCleared,
      chains: this.initialized.map((r) => ({ chainId: r.chain.chainId, managers: r.authStatus })),
    };
  }

  /** Per-chain snapshot for get_status. Never throws: a chain that cannot connect reports its error. */
  async status(): Promise<
    {
      chainId: number;
      name?: string;
      execute: boolean;
      /** The TTL this chain's intents get — the global value unless the chain overrides it. */
      intentTtlBlocks: number;
      managers: OperatorStatus[];
      balance?: WalletBalance;
      error?: string;
    }[]
  > {
    return Promise.all(
      this.chainIds.map(async (chainId) => {
        const chain = this.cfg.chains[chainId];
        try {
          const runtime = await this.get(chainId);
          return {
            chainId,
            name: runtime.clients.chain.name,
            execute: chain.execute,
            intentTtlBlocks: chain.intentTtlBlocks,
            managers: runtime.authStatus,
            balance: await this.balance(chainId),
          };
        } catch (e) {
          return {
            chainId,
            execute: chain.execute,
            intentTtlBlocks: chain.intentTtlBlocks,
            managers: [],
            // This one goes out inside an ok() envelope, so it does not pass through fail()'s redactor.
            error: redactUrls((e as Error).message),
          };
        }
      }),
    );
  }

  /** Which chains are authorized for this operator — the practical "where can I actually work" answer. */
  authorizedManagers(): { chainId: number; manager: Address }[] {
    return this.initialized.flatMap((r) =>
      r.authStatus.filter((s) => s.authorized).map((s) => ({ chainId: r.chain.chainId, manager: s.manager as Address })),
    );
  }
}
