import { randomBytes } from "node:crypto";
import type { Address } from "viem";
import { CHAIN_BY_ID } from "@config/chains";
import type { Hex } from "viem";
import { watchId, type ManagerWatchView, type SharedBinding, type WatchStrategyInfo, type WatchTerms, type WatchView } from "@/lib/watch";
import { esc, step, type Open, type Step } from "../monitor/alerts.js";
import type { ChainRead, MonitorClient } from "../monitor/collect.js";
import { readChain } from "../monitor/collect.js";
import type { Condition, ManagerSnap } from "../monitor/checks.js";
import { short } from "../monitor/checks.js";
import { AuthError, checkFresh, ownerOf, parseBindMessage, parseUnwatchMessage, parseWatchMessage, verifyOwner, type AuthClient } from "./auth.js";
import { handleUpdate, type TgUpdate } from "./bot.js";
import type { ExecutorLink } from "./executorLink.js";
import { adviceOf, byWatch, parseWatchKey, renderWatch, resolution, waitOf, watchConditions } from "./rules.js";
import { loadWatchState, saveWatchState, type Watch, type WatchState } from "./store.js";
import { StrategyCache, WatchStrategyError, type WatchStrategy } from "./strategies.js";

/**
 * Сторож — the Watcher service (task_232). Lives in the lp-monitor process: the monitor already reads
 * every production manager every five minutes, so watching a subscribed one costs no extra chain reads
 * beyond `ownerOf`. It owns its state file, the owner-facing bot and the `/v2/watch` API.
 *
 * Payment: `priceUsdc` 0 is the beta — a watch is granted `periodDays` and not extended for free; a
 * payment gate (x402) plugs in through `payment` and is what extends `until`.
 *
 * Billing is per manager and owner (task_234): a paid period covers every strategy and position the
 * owner watches on that manager. A second strategy inside the period starts free and ends with it;
 * extending one extends them all. A new owner starts over (their watches are new watches).
 *
 * Shared bindings (task_234): an owner's signed `Bind` says which positions follow which strategy, so
 * every browser shows what the owner's own browser does; an active watch says the same of its positions.
 */

export type WatchClient = MonitorClient & AuthClient;

export type PaymentResult = {
  ok: true;
  amount: string;
  ref: string;
  network: string;
  /** `network:from:nonce` of the EIP-3009 authorization (task_247): one authorization buys one period. */
  nonce?: string;
  headers?: Record<string, string>;
} | { ok: false; status: number; body: unknown; headers?: Record<string, string> };

export type PaymentGate = {
  terms: NonNullable<WatchTerms["payment"]>;
  /** Verify and settle the request's payment for one period; `resource` names what is bought. */
  charge(headers: Record<string, string | string[] | undefined>, resource: string): Promise<PaymentResult>;
};

export type WatcherDeps = {
  file: string;
  clientFor: (chainId: number) => WatchClient | undefined;
  strategies?: StrategyCache;
  /** Send Telegram HTML to a chat; true when done with it. */
  send: (chat: number, html: string) => Promise<boolean>;
  periodDays?: number;
  priceUsdc?: number;
  agentGraceSec?: number;
  renotifySec?: number;
  clearSec?: number;
  payment?: PaymentGate;
  bot?: { token: string; username: string };
  /** The cloud executor's chat links (task_273): `/start x_<token>` and `/stop` reach it through the same bot. */
  executor?: ExecutorLink;
  log?: (s: string) => void;
  /** One manager's snapshot at subscribe time (default: the monitor's own `readChain`). */
  readManager?: (client: WatchClient, chainId: number, manager: Address) => Promise<{ snap?: ManagerSnap; error?: string }>;
};

const readOne = async (client: WatchClient, chainId: number, manager: Address) => {
  const r = await readChain(client, chainId, CHAIN_BY_ID[chainId]?.name ?? String(chainId), [manager]);
  return { snap: r.snaps[0], error: r.failed[0]?.error };
};

export type ApiResult = { status: number; body: unknown; headers?: Record<string, string> };

const DAY = 86_400;
/** Strategies one manager may have signed bindings for — the state file is not a free store. */
const MAX_BINDINGS_PER_MANAGER = 16;

export class Watcher {
  state: WatchState;
  readonly strategies: StrategyCache;
  private readonly periodDays: number;
  private readonly priceUsdc: number;
  private readonly agentGraceSec: number;
  private readonly renotifySec: number;
  private readonly clearSec: number;
  private readonly log: (s: string) => void;

  constructor(private deps: WatcherDeps) {
    this.state = loadWatchState(deps.file);
    this.strategies = deps.strategies ?? new StrategyCache();
    this.periodDays = deps.periodDays ?? 30;
    this.priceUsdc = deps.payment ? (deps.priceUsdc ?? 0) : 0;
    this.agentGraceSec = deps.agentGraceSec ?? 2 * 3600;
    this.renotifySec = deps.renotifySec ?? 12 * 3600;
    this.clearSec = deps.clearSec ?? 900;
    this.log = deps.log ?? ((s) => console.log(s));
  }

  save() {
    saveWatchState(this.deps.file, this.state);
  }

  terms(): WatchTerms {
    return {
      priceUsdc: this.priceUsdc,
      periodDays: this.periodDays,
      payment: this.priceUsdc > 0 && this.deps.payment ? this.deps.payment.terms : null,
      telegramBot: this.deps.bot?.username ?? null,
      agentGraceSec: this.agentGraceSec,
    };
  }

  /** Managers with an active watch, per chain — the monitor makes sure it reads them. */
  watched(chainId: number): Address[] {
    return [...new Set(Object.values(this.state.watches).filter((w) => w.chainId === chainId && w.status === "active").map((w) => w.manager))];
  }

  // ─────────────────────────── API ───────────────────────────

  /**
   * One request at a time per manager (task_247): subscribe reads the paid period, awaits a settle that
   * takes seconds, then writes. Two Turn-ons racing each saw "unpaid" and each charged.
   */
  private locks = new Map<string, Promise<unknown>>();
  private async serial<T>(body: unknown, fn: () => Promise<T>): Promise<T> {
    const b = (body ?? {}) as { chainId?: unknown; message?: { manager?: unknown } };
    const key = `${String(b.chainId)}:${String(b.message?.manager ?? "").toLowerCase()}`;
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.locks.set(key, tail);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    }
  }

  /** True when this authorization already bought a period of some watch (task_247). */
  private spent(nonce: string): boolean {
    return Object.values(this.state.watches).some((w) => w.payments.some((p) => p.nonce === nonce));
  }

  async subscribe(body: unknown, headers: Record<string, string | string[] | undefined>, now = Math.floor(Date.now() / 1000)): Promise<ApiResult> {
    return this.serial(body, () => this.subscribeNow(body, headers, now));
  }

  private async subscribeNow(body: unknown, headers: Record<string, string | string[] | undefined>, now: number): Promise<ApiResult> {
    try {
      const b = (body ?? {}) as Record<string, unknown>;
      const chainId = Number(b.chainId);
      const client = this.deps.clientFor(chainId);
      if (!client) throw new AuthError(`chainId: not a chain the Watcher reads`);
      const msg = parseWatchMessage(b.message);
      const id = watchId(chainId, msg.manager, msg.strategy);
      const prev = this.state.watches[id];
      checkFresh(msg.issuedAt, now, prev?.issuedAt);
      const owner = await verifyOwner(client, chainId, "Watch", msg, b.signature);

      let s: WatchStrategy;
      try {
        s = await this.strategies.fresh(msg.strategy);
      } catch (e) {
        if (e instanceof WatchStrategyError) throw new AuthError(e.message, 422);
        throw e;
      }
      if (s.chainId !== chainId) throw new AuthError(`${s.id} is a strategy for chain ${s.chainId}`, 422);
      if (s.action === "notify" && msg.mode === "agent") {
        throw new AuthError(`${s.id} never moves its range, so there is no agent to audit: choose "I act myself"`, 422);
      }

      const pools = await this.positionPools(client, chainId, msg.manager, s, msg.positions);

      const active = prev?.status === "active" && prev.until > now && prev.owner === owner;
      // The manager's paid period: the latest `until` of this owner's watches on it (task_234), a turned-off
      // paid one included (task_239).
      const siblings = this.siblings(chainId, msg.manager, owner, now);
      const paidUntil = this.paidUntil(chainId, msg.manager, owner, now);
      let until = paidUntil > now ? paidUntil : now + this.periodDays * DAY;
      // A watch turned off inside its period carries its payments over, so the period stays visible as paid.
      const payments = prev && prev.owner === owner && prev.until > now ? [...prev.payments] : [];
      let paidHeaders: Record<string, string> | undefined;
      const charged = this.priceUsdc > 0 && this.deps.payment && (paidUntil <= now || b.extend === true);
      if (charged) {
        const resource = `${chainId}:${msg.manager.toLowerCase()}@${this.periodDays}d`;
        const r = await this.deps.payment!.charge(headers, resource);
        if (!r.ok) return { status: r.status, body: r.body, headers: r.headers };
        if (r.nonce && this.spent(r.nonce)) {
          this.log(`[watch] refused ${id}: authorization ${r.nonce} already paid for a watch`);
          return { status: 409, body: { error: "this payment was already used; sign a new one" } };
        }
        until = Math.max(paidUntil, now) + this.periodDays * DAY;
        payments.push({ at: now, amount: r.amount, ref: r.ref, network: r.network, ...(r.nonce ? { nonce: r.nonce } : {}) });
        paidHeaders = r.headers;
        for (const x of siblings) x.until = until;
      }

      const w: Watch = {
        id,
        chainId,
        manager: msg.manager,
        owner,
        strategy: msg.strategy,
        positions: [...new Set(msg.positions.map((x) => x.toLowerCase() as `0x${string}`))],
        mode: msg.mode,
        status: "active",
        createdAt: active ? prev.createdAt : now,
        until,
        issuedAt: Number(msg.issuedAt),
        linkToken: randomBytes(18).toString("base64url"),
        ...(active && prev.telegram && prev.owner === owner ? { telegram: prev.telegram } : {}),
        payments,
        pools,
      };
      // A new range of salts or a new mode starts the alert state over for this watch.
      for (const k of Object.keys(this.state.open)) if (parseWatchKey(k)?.watchId === id) delete this.state.open[k];
      this.state.watches[id] = w;
      this.titles.set(s.id, s.title);
      this.save();
      this.log(
        `[watch] ${active ? "updated" : "started"} ${id} (${w.mode}, ${w.positions.length} positions, until ${new Date(until * 1000).toISOString()})${charged ? " paid" : paidUntil > now ? " in the manager's paid period" : ""}`,
      );
      return {
        status: active ? 200 : 201,
        body: {
          watch: this.view(w, s, now),
          telegram: this.deps.bot ? `https://t.me/${this.deps.bot.username}?start=${w.linkToken}` : null,
        },
        ...(paidHeaders ? { headers: paidHeaders } : {}),
      };
    } catch (e) {
      return errorResult(e);
    }
  }

  /** This owner's active watches on a manager — they share one paid period. */
  private siblings(chainId: number, manager: string, owner: string, now: number): Watch[] {
    const m = manager.toLowerCase();
    return Object.values(this.state.watches).filter(
      (x) => x.chainId === chainId && x.manager.toLowerCase() === m && x.owner === owner && x.status === "active" && x.until > now,
    );
  }

  /**
   * End of this owner's paid period on a manager: active watches, and any watch with payments whatever its
   * status — turning a paid watch off does not give the period up (task_239).
   */
  private paidUntil(chainId: number, manager: string, owner: string, now: number): number {
    const m = manager.toLowerCase();
    const ws = Object.values(this.state.watches).filter(
      (x) => x.chainId === chainId && x.manager.toLowerCase() === m && x.owner === owner && x.until > now && (x.status === "active" || x.payments.length > 0),
    );
    return Math.max(0, ...ws.map((x) => x.until));
  }

  /** Each salt's pool, after checking the manager is the strategy's kind and every salt is in its pools. */
  private async positionPools(client: WatchClient, chainId: number, manager: Address, s: WatchStrategy, salts: readonly Hex[]): Promise<Record<string, Hex>> {
    const read = await (this.deps.readManager ?? readOne)(client, chainId, manager);
    const snap = read.snap;
    if (!snap) throw new AuthError(`The manager could not be read: ${read.error ?? "no answer"}`, 502);
    if (snap.product && snap.product !== s.product) throw new AuthError(`${s.id} is for ${s.product} managers`, 422);
    const bySalt = new Map(snap.positions.map((p) => [p.salt.toLowerCase(), p]));
    const out: Record<string, Hex> = {};
    for (const salt of salts) {
      const p = bySalt.get(salt.toLowerCase());
      if (!p) throw new AuthError(`Position ${short(salt)} is not in this manager`, 422);
      if (!s.pools.includes(p.poolId.toLowerCase())) throw new AuthError(`Position ${short(salt)} is not in one of the strategy's pools`, 422);
      out[salt.toLowerCase()] = p.poolId.toLowerCase() as Hex;
    }
    return out;
  }

  /** `POST /v2/watch/bind`: the owner's signed binding of positions to a strategy; no positions forgets it. */
  async bind(body: unknown, now = Math.floor(Date.now() / 1000)): Promise<ApiResult> {
    try {
      const b = (body ?? {}) as Record<string, unknown>;
      const chainId = Number(b.chainId);
      const client = this.deps.clientFor(chainId);
      if (!client) throw new AuthError("chainId: not a chain the Watcher reads");
      const msg = parseBindMessage(b.message);
      const id = watchId(chainId, msg.manager, msg.strategy);
      const prev = this.state.bindings[id];
      checkFresh(msg.issuedAt, now, Math.max(prev?.issuedAt ?? 0, this.unbound.get(id) ?? 0));
      const owner = await verifyOwner(client, chainId, "Bind", msg, b.signature);
      if (!msg.positions.length) {
        delete this.state.bindings[id];
      } else {
        let s: WatchStrategy;
        try {
          s = await this.strategies.fresh(msg.strategy);
        } catch (e) {
          if (e instanceof WatchStrategyError) throw new AuthError(e.message, 422);
          throw e;
        }
        if (s.chainId !== chainId) throw new AuthError(`${s.id} is a strategy for chain ${s.chainId}`, 422);
        const pools = await this.positionPools(client, chainId, msg.manager, s, msg.positions);
        const m = msg.manager.toLowerCase();
        const others = Object.values(this.state.bindings).filter((x) => x.chainId === chainId && x.manager.toLowerCase() === m && x.id !== id);
        if (others.length >= MAX_BINDINGS_PER_MANAGER) throw new AuthError(`A manager may share at most ${MAX_BINDINGS_PER_MANAGER} strategies`, 422);
        this.state.bindings[id] = {
          id,
          chainId,
          manager: m as Address,
          owner,
          strategy: msg.strategy,
          positions: Object.entries(pools).map(([salt, poolId]) => ({ salt: salt as Hex, poolId })),
          issuedAt: Number(msg.issuedAt),
        };
        this.titles.set(s.id, s.title);
      }
      if (!msg.positions.length) this.unbound.set(id, Number(msg.issuedAt));
      this.save();
      this.log(`[watch] ${msg.positions.length ? "bound" : "unbound"} ${id} (${msg.positions.length} positions)`);
      return { status: 200, body: { bindings: await this.sharedBindings(chainId, msg.manager, owner) } };
    } catch (e) {
      return errorResult(e);
    }
  }
  /**
   * Last unbind signature per id, so a replayed Bind cannot bring a forgotten binding back. In memory is
   * enough: a signature is only good for ten minutes.
   */
  private unbound = new Map<string, number>();

  private owners = new Map<string, { owner: Address; at: number }>();
  /** The manager's current owner, cached for five minutes (bindings are public reads). */
  private async currentOwner(chainId: number, manager: string): Promise<Address | undefined> {
    const key = `${chainId}:${manager.toLowerCase()}`;
    const c = this.owners.get(key);
    const nowMs = Date.now();
    if (c && nowMs - c.at < 300_000) return c.owner;
    const client = this.deps.clientFor(chainId);
    if (!client) return undefined;
    try {
      const owner = await ownerOf(client, manager as Address);
      this.owners.set(key, { owner, at: nowMs });
      return owner;
    } catch {
      return c?.owner;
    }
  }

  /** The manager's bindings every browser sees: the current owner's signed ones and active watches. */
  async sharedBindings(chainId: number, manager: string, knownOwner?: Address, now = Math.floor(Date.now() / 1000)): Promise<SharedBinding[]> {
    const m = manager.toLowerCase();
    const binds = Object.values(this.state.bindings).filter((x) => x.chainId === chainId && x.manager.toLowerCase() === m);
    const watches = Object.values(this.state.watches).filter((x) => x.chainId === chainId && x.manager.toLowerCase() === m && x.status === "active" && x.until > now);
    if (!binds.length && !watches.length) return [];
    const owner = knownOwner ?? (await this.currentOwner(chainId, manager));
    if (!owner) return [];
    const out = new Map<string, SharedBinding>();
    const add = async (strategy: string, salt: Hex, poolId: Hex | undefined, source: SharedBinding["source"], at: number) => {
      if (!poolId) return;
      const s = await this.strategies.get(strategy);
      const prev = out.get(salt);
      if (prev && prev.at >= at) return; // one position follows one strategy: the newest statement wins
      out.set(salt, {
        strategy,
        title: s?.title ?? this.strategyTitle(strategy),
        version: s?.version ?? "",
        salt,
        poolId,
        source,
        at,
      });
    };
    for (const x of binds) if (x.owner === owner) for (const p of x.positions) await add(x.strategy, p.salt, p.poolId, "bind", x.issuedAt);
    for (const w of watches) if (w.owner === owner) for (const salt of w.positions) await add(w.strategy, salt, w.pools?.[salt], "watch", w.issuedAt);
    return [...out.values()];
  }

  async cancel(body: unknown, now = Math.floor(Date.now() / 1000)): Promise<ApiResult> {
    return this.serial(body, () => this.cancelNow(body, now));
  }

  private async cancelNow(body: unknown, now: number): Promise<ApiResult> {
    try {
      const b = (body ?? {}) as Record<string, unknown>;
      const chainId = Number(b.chainId);
      const client = this.deps.clientFor(chainId);
      if (!client) throw new AuthError("chainId: not a chain the Watcher reads");
      const msg = parseUnwatchMessage(b.message);
      const w = this.state.watches[watchId(chainId, msg.manager, msg.strategy)];
      if (!w) throw new AuthError("No such watch", 404);
      checkFresh(msg.issuedAt, now, w.issuedAt);
      await verifyOwner(client, chainId, "Unwatch", msg, b.signature);
      w.status = "cancelled";
      w.issuedAt = Number(msg.issuedAt);
      for (const k of Object.keys(this.state.open)) if (parseWatchKey(k)?.watchId === w.id) delete this.state.open[k];
      this.save();
      this.log(`[watch] cancelled ${w.id}`);
      return { status: 200, body: { watch: this.view(w, undefined, now) } };
    } catch (e) {
      return errorResult(e);
    }
  }

  /** Whether the Watcher can follow a strategy — the app asks before offering it. */
  async strategyInfo(id: string): Promise<ApiResult> {
    if (!/^think-tank\/[a-z0-9._-]{1,160}$/.test(id)) return { status: 400, body: { error: "id: not a Think Tank strategy id" } };
    const r = await this.strategies.check(id);
    const body: WatchStrategyInfo = r.ok
      ? { ok: true, id, title: r.s.title, action: r.s.action, waitSec: r.s.dwellSec }
      : { ok: false, id, reason: r.reason.replace(`${id}: `, "") };
    return { status: 200, body };
  }

  async list(chainId: number, manager: string, now = Math.floor(Date.now() / 1000)): Promise<ApiResult> {
    const m = manager.toLowerCase();
    const ws = Object.values(this.state.watches).filter((w) => w.chainId === chainId && w.manager.toLowerCase() === m && w.status !== "cancelled");
    const out: WatchView[] = [];
    for (const w of ws) out.push(this.view(w, await this.strategies.get(w.strategy), now));
    const body: ManagerWatchView = { watches: out, bindings: await this.sharedBindings(chainId, manager, undefined, now) };
    return { status: 200, body };
  }

  view(w: Watch, s: WatchStrategy | undefined, now: number): WatchView {
    return {
      id: w.id,
      chainId: w.chainId,
      manager: w.manager,
      strategy: {
        id: w.strategy,
        title: s?.title ?? w.strategy,
        version: s?.version ?? "",
        slug: s?.slug ?? w.strategy.replace(/^think-tank\//, ""),
        action: s?.action ?? "recenter",
      },
      positions: w.positions,
      mode: w.mode,
      status: w.status,
      createdAt: w.createdAt,
      until: w.until,
      telegram: !!w.telegram,
      advice: w.status === "active" ? adviceOf(w, this.state.open, now, s ? waitOf(w, s, this.agentGraceSec) : 0, s?.action) : [],
    };
  }

  // ─────────────────────────── owner index ───────────────────────────

  /**
   * Who owns which production manager, as of the monitor's last read of it (task_235). The app's manager
   * list comes from the Envelop oracle; when that does not answer, this is the fallback — without it
   * every browser scans the factory logs through the site's RPC, hundreds of `eth_getLogs` a visit.
   * A manager whose read failed this cycle keeps its last known owner.
   */
  private owned = new Map<string, { chainId: number; manager: Address; owner: string; product?: "stable" | "volatile"; at: number }>();
  private indexedAt = 0;

  private indexOwners(reads: ReadonlyMap<number, ChainRead>, now: number) {
    for (const [chainId, r] of reads) {
      for (const snap of r.snaps) {
        if (!snap.owner) continue;
        this.owned.set(`${chainId}:${snap.manager.toLowerCase()}`, { chainId, manager: snap.manager, owner: snap.owner.toLowerCase(), product: snap.product, at: now });
      }
    }
    if (reads.size) this.indexedAt = now;
  }

  /** `GET /v2/watch/owned/<owner>`: the managers the monitor last saw this wallet own, on every chain it reads. */
  ownedBy(owner: string, now = Math.floor(Date.now() / 1000)): ApiResult {
    if (!this.indexedAt) return { status: 503, body: { error: "The index is not built yet: the monitor's first read is still running" } };
    const o = owner.toLowerCase();
    const managers = [...this.owned.values()].filter((x) => x.owner === o).map(({ chainId, manager, product }) => ({ chainId, manager, ...(product ? { product } : {}) }));
    return { status: 200, body: { source: "monitor", managers, indexedAt: this.indexedAt, ageSec: now - this.indexedAt } };
  }

  // ─────────────────────────── cycle ───────────────────────────

  /**
   * After the monitor read its chains: evaluate every active watch against its manager's snapshot,
   * step the alerts, write to each watch's chat. `reads` holds what the monitor read this cycle; a
   * watched manager it did not read (failed, or on a chain it skipped) keeps its alerts as they were.
   */
  async cycle(reads: ReadonlyMap<number, ChainRead>, now = Math.floor(Date.now() / 1000)): Promise<void> {
    this.indexOwners(reads, now);
    const conditions: Condition[] = [];
    const observed = new Set<string>();
    const snaps = new Map<string, ManagerSnap>();
    for (const [chainId, r] of reads) for (const s of r.snaps) snaps.set(`${chainId}:${s.manager.toLowerCase()}`, s);

    for (const w of Object.values(this.state.watches)) {
      if (w.status !== "active") continue;
      if (now >= w.until) {
        w.status = "expired";
        await this.notify(w, `⏳ Watcher: your watch of ${short(w.manager)} has ended. Nothing is watched now; your positions stay as they are. Renew it on the manager's page.`);
        continue;
      }
      if (w.until - now <= 3 * DAY && w.warnedFor !== w.until) {
        w.warnedFor = w.until;
        await this.notify(w, `⏳ Watcher: your watch of ${short(w.manager)} ends on ${new Date(w.until * 1000).toISOString().slice(0, 10)}.`);
      }
      const client = this.deps.clientFor(w.chainId);
      const snap = snaps.get(`${w.chainId}:${w.manager.toLowerCase()}`);
      if (!client || !snap) continue;
      try {
        if ((await ownerOf(client, w.manager)) !== w.owner) {
          w.status = "owner-changed";
          await this.notify(w, `Watcher: manager ${short(w.manager)} has a new owner, so this watch has ended.`);
          delete w.telegram;
          continue;
        }
      } catch {
        continue; // ownerOf not answering this cycle: neither evaluate nor resolve
      }
      if (!w.pools || w.positions.some((x) => !w.pools![x])) {
        w.pools = Object.fromEntries(snap.positions.filter((p) => w.positions.includes(p.salt.toLowerCase() as Hex)).map((p) => [p.salt.toLowerCase(), p.poolId.toLowerCase() as Hex]));
      }
      const s = await this.strategies.get(w.strategy);
      if (!s) continue;
      if (s.archived && !w.archivedNoticeAt) {
        w.archivedNoticeAt = now;
        const when = s.archived.at ? ` on ${s.archived.at.slice(0, 10)}` : "";
        await this.notify(
          w,
          `Watcher: Envelop Think Tank archived “${esc(s.title)}”${when}${s.archived.detail ? ` (${esc(s.archived.detail)})` : ""}. ` +
            `It is no longer offered, but your watch of ${short(w.manager)} keeps following its rules until ${new Date(w.until * 1000).toISOString().slice(0, 10)}. ` +
            `You decide whether to keep the playbook.`,
        );
      }
      observed.add(w.id);
      conditions.push(...watchConditions(w, s, snap, reads.get(w.chainId)!.tokens, this.agentGraceSec));
    }

    const st = step(this.state.open, conditions, (key) => observed.has(parseWatchKey(key)?.watchId ?? ""), now, this.renotifySec, this.clearSec);
    for (const e of st.resolved) {
      const k = parseWatchKey(e.key);
      const w = k && this.state.watches[k.watchId];
      if (w) e.text = `${e.text.split(" — ")[0]} — ${resolution(e.key, snaps.get(`${w.chainId}:${w.manager.toLowerCase()}`))}`;
    }
    this.state.open = await this.deliver(st);
    this.save();
  }

  private async deliver(st: Step): Promise<Open> {
    const next = { ...st.next };
    for (const [id, part] of byWatch(st)) {
      const w = this.state.watches[id];
      if (!w?.telegram) continue;
      let ok = true;
      for (const text of renderWatch(part, Math.floor(Date.now() / 1000))) ok = (await this.deps.send(w.telegram.chat, text)) && ok;
      if (ok) continue;
      // Not delivered: try the same again next cycle (alerts.ts semantics, as in the monitor).
      for (const f of part.fired) if (next[f.key]) next[f.key] = { ...next[f.key], notifiedAt: undefined, lastNotified: undefined };
      for (const r of part.resolved) next[r.key] = this.state.open[r.key];
    }
    return next;
  }

  private async notify(w: Watch, text: string) {
    if (w.telegram) await this.deps.send(w.telegram.chat, text);
  }

  // ─────────────────────────── bot ───────────────────────────

  async onUpdates(updates: readonly TgUpdate[], now = Math.floor(Date.now() / 1000)): Promise<void> {
    let changed = false;
    for (const u of updates) {
      this.state.tgOffset = Math.max(this.state.tgOffset, u.update_id + 1);
      const chat = u.message?.chat?.id;
      const [cmd, arg] = (u.message?.text ?? "").trim().split(/\s+/, 2);
      // The executor's link token is "x_…": not a watch, so it never reaches handleUpdate's "expired" answer.
      if (chat !== undefined && cmd === "/start" && arg?.startsWith("x_") && this.deps.executor) {
        const b = await this.deps.executor.bind(arg.slice(2), chat).catch(() => null);
        await this.deps.send(
          chat,
          b
            ? `🤖 Cloud executor connected.\nManager ${b.manager.slice(0, 10)}… on chain ${b.chainId}, strategy <b>${b.strategy.replace(/[<>&]/g, "")}</b>.\nI will write here when it acts, holds a decision for you, or stops. /stop ends it.`
            : "This link has expired. Turn the cloud executor on again in the app (Operators) to get a new one.",
        );
        continue;
      }
      const r = handleUpdate(this.state, u, now, (id) => this.strategyTitle(id));
      if (chat !== undefined && cmd === "/stop" && this.deps.executor) {
        const n = await this.deps.executor.unbind(chat).catch(() => 0);
        if (n && r.replies[0]?.text.startsWith("Nothing is sent here")) r.replies[0].text = "I will not write here any more.";
      }
      changed ||= r.changed;
      for (const x of r.replies) await this.deps.send(x.chat, x.text);
    }
    if (updates.length || changed) this.save();
  }

  private titles = new Map<string, string>();
  private strategyTitle(id: string) {
    return this.titles.get(id) ?? id;
  }
  async warmTitles() {
    for (const id of new Set(Object.values(this.state.watches).map((w) => w.strategy))) {
      const s = await this.strategies.get(id);
      if (s) this.titles.set(id, s.title);
    }
  }
}

function errorResult(e: unknown): ApiResult {
  if (e instanceof AuthError) return { status: e.status, body: { error: e.message } };
  console.error("[watch] request failed:", e);
  return { status: 500, body: { error: "internal error" } };
}

export type { Condition };
