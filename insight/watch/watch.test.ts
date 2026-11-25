import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verifyTypedData, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getSqrtRatioAtTick } from "@/lib/planner/allocate";
import { BIND_TYPES, UNWATCH_TYPES, WATCH_TYPES, watchDomain, watchId, type ManagerWatchView } from "@/lib/watch";
import type { ChainRead } from "../monitor/collect.js";
import type { ManagerSnap, PositionSnap, TokenInfo } from "../monitor/checks.js";
import { handleUpdate } from "./bot.js";
import { parseWatchKey, resolution, watchConditions, watchKey } from "./rules.js";
import { Watcher, type PaymentResult, type WatchClient, type WatcherDeps } from "./service.js";
import { emptyWatchState, type Watch } from "./store.js";
import { StrategyCache, WatchStrategyError, hashStrategy, type WatchStrategy } from "./strategies.js";

const owner = privateKeyToAccount(("0x" + "ab".repeat(32)) as Hex);
const stranger = privateKeyToAccount(("0x" + "cd".repeat(32)) as Hex);
const CHAIN = 42161;
const MANAGER = "0x3d536d021f75a96F46f2f07A5Ef6F59014D6dBDe" as Address;
const USDC = "0x00000000000000000000000000000000000000c1" as Address;
const WETH = "0x00000000000000000000000000000000000000e1" as Address;
const POOL = ("0x" + "22".repeat(32)) as Hex;
const OTHER_POOL = ("0x" + "33".repeat(32)) as Hex;
const SALT = ("0x" + "11".repeat(32)) as Hex;
const SALT2 = ("0x" + "44".repeat(32)) as Hex;
const STRATEGY = "think-tank/eth-usdc-wide";
const tokens = new Map<string, TokenInfo>([
  [USDC.toLowerCase(), { symbol: "USDC", decimals: 6, usd: 1 }],
  [WETH.toLowerCase(), { symbol: "WETH", decimals: 18, usd: 2000 }],
]);

const strategy: WatchStrategy = {
  id: STRATEGY,
  slug: "eth-usdc-wide",
  title: "ETH/USDC wide, recenter after 24h",
  version: "1.0.0",
  sha256: "00",
  chainId: CHAIN,
  product: "volatile",
  pools: [POOL.toLowerCase()],
  action: "recenter",
  dwellSec: 24 * 3600,
  hysteresisFrac: 0,
};

const pos = (over: Partial<PositionSnap> = {}): PositionSnap => ({
  salt: SALT,
  poolId: POOL,
  currency0: USDC,
  currency1: WETH,
  tickLower: -100,
  tickUpper: 100,
  liquidity: 10n ** 12n,
  sqrtPriceX96: getSqrtRatioAtTick(0),
  amount0: 50_000_000n,
  amount1: 0n,
  ...over,
});
const snapOf = (positions: PositionSnap[]): ManagerSnap => ({
  chainId: CHAIN,
  chainName: "Arbitrum One",
  manager: MANAGER,
  product: "volatile",
  oracleWired: false,
  positions,
  idle: [],
});
const readsOf = (s: ManagerSnap): Map<number, ChainRead> => new Map([[CHAIN, { snaps: [s], tokens, failed: [], sequencerDown: [] }]]);

const watch = (over: Partial<Watch> = {}): Watch => ({
  id: watchId(CHAIN, MANAGER, STRATEGY),
  chainId: CHAIN,
  manager: MANAGER,
  owner: owner.address.toLowerCase() as Address,
  strategy: STRATEGY,
  positions: [SALT],
  mode: "owner",
  status: "active",
  createdAt: 0,
  until: 10 ** 10,
  issuedAt: 0,
  linkToken: "tok",
  payments: [],
  ...over,
});

describe("watch rules", () => {
  it("is quiet in range and waits the strategy's dwell out of range", () => {
    expect(watchConditions(watch(), strategy, snapOf([pos()]), tokens, 7200)).toEqual([]);
    const [c] = watchConditions(watch(), strategy, snapOf([pos({ sqrtPriceX96: getSqrtRatioAtTick(150) })]), tokens, 7200);
    expect(c.dwellSec).toBe(24 * 3600);
    expect(c.text).toMatch(/out of range.*above the upper edge.*The strategy says recenter/);
    expect(Object.values(c.links!)[0]).toBe(`https://unisafe.envelop.is/manager/${CHAIN}/${MANAGER}?recenter=${SALT}`);
  });

  it("adds the agent grace in agent mode and says the agent missed it", () => {
    const [c] = watchConditions(watch({ mode: "agent" }), strategy, snapOf([pos({ sqrtPriceX96: getSqrtRatioAtTick(-150) })]), tokens, 7200);
    expect(c.dwellSec).toBe(24 * 3600 + 7200);
    expect(c.text).toMatch(/your agent has not/);
  });

  it("for a static (notify) strategy says the range is left alone, links the manager, and adds no agent grace", () => {
    const st: WatchStrategy = { ...strategy, action: "notify", dwellSec: 6 * 3600 };
    const [c] = watchConditions(watch({ mode: "agent" }), st, snapOf([pos({ sqrtPriceX96: getSqrtRatioAtTick(150) })]), tokens, 7200);
    expect(c.dwellSec).toBe(6 * 3600);
    expect(c.text).toMatch(/out of range.*earns no fees.*keeps its range: nothing to sign/);
    expect(c.text).not.toMatch(/recenter/i);
    expect(c.links).toEqual({ "Open the manager": `https://unisafe.envelop.is/manager/${CHAIN}/${MANAGER}` });
  });

  it("watches only the subscribed positions", () => {
    const out = getSqrtRatioAtTick(150);
    const cs = watchConditions(watch(), strategy, snapOf([pos({ sqrtPriceX96: out }), pos({ salt: SALT2, sqrtPriceX96: out })]), tokens, 0);
    expect(cs.map((c) => parseWatchKey(c.key)?.salt)).toEqual([SALT.toLowerCase()]);
  });

  it("tells a recenter from the price coming back and from a closed position", () => {
    const key = watchKey("w", SALT, -100, 100);
    expect(resolution(key, snapOf([pos({ tickLower: 40, tickUpper: 240 })]))).toBe("recentered");
    expect(resolution(key, snapOf([pos()]))).toBe("back in range");
    expect(resolution(key, snapOf([pos({ liquidity: 0n })]))).toBe("position closed");
  });
});

describe("watch bot", () => {
  it("links a chat by the start token only, and /stop unlinks it", () => {
    const s = emptyWatchState();
    const w = watch();
    s.watches[w.id] = w;
    const t = () => "T";
    expect(handleUpdate(s, { update_id: 1, message: { chat: { id: 7 }, text: "/start wrong" } }, 0, t).changed).toBe(false);
    const r = handleUpdate(s, { update_id: 2, message: { chat: { id: 7 }, text: "/start tok" } }, 5, t);
    expect(r.changed).toBe(true);
    expect(w.telegram).toEqual({ chat: 7, linkedAt: 5 });
    handleUpdate(s, { update_id: 3, message: { chat: { id: 7 }, text: "/stop" } }, 6, t);
    expect(w.telegram).toBeUndefined();
  });
});

describe("hashStrategy", () => {
  it("is sha256(json ‖ 0x00 ‖ md), as the agent pins it", () => {
    expect(hashStrategy(new TextEncoder().encode("{}"), new TextEncoder().encode("# x"))).toMatch(/^[0-9a-f]{64}$/);
    expect(hashStrategy(new TextEncoder().encode("a"), new TextEncoder().encode("b"))).not.toBe(hashStrategy(new TextEncoder().encode("ab"), new Uint8Array()));
  });
});

describe("Watcher", () => {
  let dir: string;
  let sent: { chat: number; text: string }[];
  let currentOwner: Address;
  let snap: ManagerSnap;
  const NOW = 1_800_000_000;

  const client: WatchClient = {
    getBlockNumber: async () => 0n,
    getBlock: async () => ({ timestamp: 0n }),
    getLogs: async () => [],
    readContract: async (a) => {
      if ((a as { functionName: string }).functionName === "ownerOf") return currentOwner;
      throw new Error("unexpected read");
    },
    verifyTypedData: (a) => verifyTypedData(a as Parameters<typeof verifyTypedData>[0]),
  };
  const make = (over: Partial<WatcherDeps> = {}) =>
    new Watcher({
      file: join(dir, "watch.json"),
      clientFor: (id) => (id === CHAIN ? client : undefined),
      strategies: new StrategyCache(async () => strategy),
      send: async (chat, text) => {
        sent.push({ chat, text });
        return true;
      },
      bot: { token: "x", username: "unisafe_watch_bot" },
      readManager: async () => ({ snap }),
      log: () => undefined,
      ...over,
    });
  it("hands /start x_<token> to the cloud executor and /stop to both (task_273)", async () => {
    const calls: string[] = [];
    const w = make({
      executor: {
        bind: async (token, chat) => (calls.push(`bind ${token} ${chat}`), token === "good" ? { manager: MANAGER, chainId: CHAIN, strategy: "envelop/compound" } : null),
        unbind: async (chat) => (calls.push(`unbind ${chat}`), 1),
        outbox: async () => [],
        ack: async () => undefined,
      },
    });
    await w.onUpdates([{ update_id: 1, message: { chat: { id: 9 }, text: "/start x_good" } }], NOW);
    await w.onUpdates([{ update_id: 2, message: { chat: { id: 9 }, text: "/start x_bad" } }], NOW);
    await w.onUpdates([{ update_id: 3, message: { chat: { id: 9 }, text: "/stop" } }], NOW);
    expect(calls).toEqual(["bind good 9", "bind bad 9", "unbind 9"]);
    expect(sent.map((x) => x.text)).toEqual([expect.stringMatching(/Cloud executor connected/), expect.stringMatching(/expired/), "I will not write here any more."]);
  });

  const sign = async (by = owner, over: Record<string, unknown> = {}) => {
    const message = { manager: MANAGER, strategy: STRATEGY, positions: [SALT], mode: "owner", issuedAt: BigInt(NOW), ...over };
    const signature = await by.signTypedData({ domain: watchDomain(CHAIN), types: WATCH_TYPES, primaryType: "Watch", message: message as never });
    return { chainId: CHAIN, message: { ...message, issuedAt: String(message.issuedAt) }, signature };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "watch-"));
    sent = [];
    currentOwner = owner.address;
    snap = snapOf([pos()]);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("starts a watch for the owner's signature and hands out a Telegram link", async () => {
    const w = make();
    const r = await w.subscribe(await sign(), {}, NOW);
    expect(r.status).toBe(201);
    const body = r.body as { watch: { status: string; until: number; positions: string[] }; telegram: string };
    expect(body.watch.status).toBe("active");
    expect(body.watch.until).toBe(NOW + 30 * 86_400);
    expect(body.telegram).toMatch(/^https:\/\/t\.me\/unisafe_watch_bot\?start=[A-Za-z0-9_-]{24}$/);
    // Persisted, and the token is never in a GET.
    const again = make();
    const list = (await again.list(CHAIN, MANAGER, NOW)).body as { watches: unknown[] };
    expect(list.watches).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain(body.telegram.split("=")[1]);
  });

  it("refuses someone else's signature, a replay, a stale one and a position outside the strategy", async () => {
    const w = make();
    expect((await w.subscribe(await sign(stranger), {}, NOW)).status).toBe(403);
    expect((await w.subscribe(await sign(), {}, NOW + 3600)).status).toBe(400);
    const first = await sign();
    expect((await w.subscribe(first, {}, NOW)).status).toBe(201);
    expect((await w.subscribe(first, {}, NOW + 1)).status).toBe(400);
    snap = snapOf([pos(), pos({ salt: SALT2, poolId: OTHER_POOL })]);
    const r = await w.subscribe(await sign(owner, { positions: [SALT2], issuedAt: BigInt(NOW + 2) }), {}, NOW + 2);
    expect(r.status).toBe(422);
    expect((r.body as { error: string }).error).toMatch(/not in one of the strategy's pools/);
  });

  it("follows a static (notify) strategy: owner mode only, advice with nothing to sign", async () => {
    const st: WatchStrategy = { ...strategy, action: "notify", dwellSec: 3600 };
    const w = make({ strategies: new StrategyCache(async () => st) });
    const agent = await w.subscribe(await sign(owner, { mode: "agent" }), {}, NOW);
    expect(agent.status).toBe(422);
    expect((agent.body as { error: string }).error).toMatch(/no agent to audit/);
    expect((await w.subscribe(await sign(owner, { issuedAt: BigInt(NOW + 1) }), {}, NOW + 1)).status).toBe(201);
    w.state.watches[watchId(CHAIN, MANAGER, STRATEGY)].telegram = { chat: 42, linkedAt: NOW };
    snap = snapOf([pos({ sqrtPriceX96: getSqrtRatioAtTick(150) })]);
    await w.cycle(readsOf(snap), NOW + 60);
    await w.cycle(readsOf(snap), NOW + 3700);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/keeps its range/);
    expect(sent[0].text).not.toContain("?recenter=");
    const view = ((await w.list(CHAIN, MANAGER, NOW + 3700)).body as { watches: { strategy: { action: string }; advice: { action: string; state: string; path: string }[] }[] }).watches[0];
    expect(view.strategy.action).toBe("notify");
    expect(view.advice[0]).toMatchObject({ action: "notify", state: "due", path: `/manager/${CHAIN}/${MANAGER}` });
  });

  it("answers whether it can follow a strategy before anyone signs, and remembers a refusal", async () => {
    let loads = 0;
    const cache = new StrategyCache(async (id) => {
      loads++;
      if (id.endsWith("hold-only")) throw new WatchStrategyError(`${id}: the strategy has no out-of-range rule the Watcher can follow`);
      return { ...strategy, action: "notify", dwellSec: 7200 };
    });
    const w = make({ strategies: cache });
    expect((await w.strategyInfo(STRATEGY)).body).toEqual({ ok: true, id: STRATEGY, title: strategy.title, action: "notify", waitSec: 7200 });
    const no = await w.strategyInfo("think-tank/hold-only");
    expect(no.body).toEqual({ ok: false, id: "think-tank/hold-only", reason: "the strategy has no out-of-range rule the Watcher can follow" });
    await w.strategyInfo("think-tank/hold-only");
    expect(loads).toBe(2);
    expect((await w.strategyInfo("../etc/passwd")).status).toBe(400);
  });

  it("does not extend a beta watch for free", async () => {
    const w = make();
    await w.subscribe(await sign(), {}, NOW);
    const r = await w.subscribe(await sign(owner, { issuedAt: BigInt(NOW + 100), mode: "agent" }), {}, NOW + 100);
    expect(r.status).toBe(200);
    expect((r.body as { watch: { until: number; mode: string } }).watch).toMatchObject({ until: NOW + 30 * 86_400, mode: "agent" });
  });

  it("says nothing until the strategy's wait, then sends the intent, then the resolution", async () => {
    const w = make();
    await w.subscribe(await sign(), {}, NOW);
    w.state.watches[watchId(CHAIN, MANAGER, STRATEGY)].telegram = { chat: 42, linkedAt: NOW };
    const out = snapOf([pos({ sqrtPriceX96: getSqrtRatioAtTick(150) })]);
    await w.cycle(readsOf(out), NOW + 60);
    expect(sent).toEqual([]);
    const waiting = ((await w.list(CHAIN, MANAGER, NOW + 120)).body as { watches: { advice: { state: string; waitSec: number }[] }[] }).watches[0].advice;
    expect(waiting).toMatchObject([{ state: "waiting", waitSec: 24 * 3600 }]);

    await w.cycle(readsOf(out), NOW + 60 + 24 * 3600);
    expect(sent).toHaveLength(1);
    expect(sent[0].chat).toBe(42);
    expect(sent[0].text).toMatch(/Watcher · .*The strategy says recenter/);
    expect(sent[0].text).toContain(`?recenter=${SALT}`);
    const due = ((await w.list(CHAIN, MANAGER, NOW + 25 * 3600)).body as { watches: { advice: { state: string; path: string }[] }[] }).watches[0].advice;
    expect(due).toMatchObject([{ state: "due", path: `/manager/${CHAIN}/${MANAGER}?recenter=${SALT}` }]);

    // Recentered: same salt, new range → the old condition resolves (after the clear delay).
    const moved = snapOf([pos({ tickLower: 40, tickUpper: 240, sqrtPriceX96: getSqrtRatioAtTick(150) })]);
    await w.cycle(readsOf(moved), NOW + 25 * 3600);
    await w.cycle(readsOf(moved), NOW + 26 * 3600);
    expect(sent.at(-1)!.text).toMatch(/recentered/);
  });

  it("keeps a paid watch running on a strategy the factory archived, after a restart (task_266)", async () => {
    const w = make();
    await w.subscribe(await sign(), {}, NOW);
    // Restart: a fresh cache whose loader finds the id only in the archive, and only when asked to.
    const archived = { at: "2026-11-12T13:23:47Z", reason: "breached", detail: "NAV drawdown 10.233% exceeded the 10.0% limit" };
    const asked: (boolean | undefined)[] = [];
    const restarted = make({
      strategies: new StrategyCache(async (_id, opts) => {
        asked.push(opts?.allowArchived);
        if (!opts?.allowArchived) throw new WatchStrategyError(`${STRATEGY} is not on the Think Tank shelf`);
        return { ...strategy, archived };
      }),
    });
    restarted.state.watches[watchId(CHAIN, MANAGER, STRATEGY)].telegram = { chat: 42, linkedAt: NOW };
    const out = snapOf([pos({ sqrtPriceX96: getSqrtRatioAtTick(150) })]);
    await restarted.cycle(readsOf(out), NOW + 60);
    expect(asked).toEqual([true]);
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/archived “ETH\/USDC wide, recenter after 24h” on 2026-11-12 \(NAV drawdown 10\.233% exceeded the 10\.0% limit\)/);
    expect(sent[0].text).toMatch(/keeps following its rules/);

    await restarted.cycle(readsOf(out), NOW + 60 + 24 * 3600);
    expect(sent).toHaveLength(2); // the notice once, then the recenter call as before
    expect(sent[1].text).toMatch(/The strategy says recenter/);
    // A renewal or a new subscription never starts on an archived strategy.
    expect((await restarted.strategyInfo(STRATEGY)).body).toMatchObject({ ok: false });
  });

  it("ends the watch when the manager changes hands, and on expiry", async () => {
    const w = make();
    await w.subscribe(await sign(), {}, NOW);
    const id = watchId(CHAIN, MANAGER, STRATEGY);
    w.state.watches[id].telegram = { chat: 42, linkedAt: NOW };
    currentOwner = stranger.address;
    await w.cycle(readsOf(snap), NOW + 60);
    expect(w.state.watches[id].status).toBe("owner-changed");
    expect(w.state.watches[id].telegram).toBeUndefined();

    currentOwner = owner.address;
    await w.subscribe(await sign(owner, { issuedAt: BigInt(NOW + 100) }), {}, NOW + 100);
    await w.cycle(readsOf(snap), NOW + 100 + 30 * 86_400);
    expect(w.state.watches[id].status).toBe("expired");
  });

  it("charges through the payment gate: 402 passes through, a settled payment buys and extends a period", async () => {
    let paid = false;
    const charges: string[] = [];
    const w = new Watcher({
      file: join(dir, "paid.json"),
      clientFor: () => client,
      strategies: new StrategyCache(async () => strategy),
      send: async () => true,
      readManager: async () => ({ snap }),
      log: () => undefined,
      priceUsdc: 2,
      payment: {
        terms: { scheme: "x402", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: owner.address },
        charge: async (_h, resource): Promise<PaymentResult> => {
          charges.push(resource);
          return paid
            ? { ok: true, amount: "2000000", ref: "0xtx", network: "eip155:8453", headers: { "PAYMENT-RESPONSE": "r" } }
            : { ok: false, status: 402, body: { error: "payment required" }, headers: { "PAYMENT-REQUIRED": "q" } };
        },
      },
    });
    expect(w.terms()).toMatchObject({ priceUsdc: 2, payment: { network: "eip155:8453" } });
    const unpaid = await w.subscribe(await sign(), {}, NOW);
    expect(unpaid).toMatchObject({ status: 402, headers: { "PAYMENT-REQUIRED": "q" } });
    expect(w.state.watches).toEqual({});

    paid = true;
    const r = await w.subscribe(await sign(owner, { issuedAt: BigInt(NOW + 1) }), {}, NOW + 1);
    expect(r).toMatchObject({ status: 201, headers: { "PAYMENT-RESPONSE": "r" } });
    expect(charges.at(-1)).toBe(`${CHAIN}:${MANAGER.toLowerCase()}@30d`);
    // An update without `extend` is free and keeps the period; `extend` buys the next one on top.
    const upd = await w.subscribe(await sign(owner, { issuedAt: BigInt(NOW + 2) }), {}, NOW + 2);
    expect((upd.body as { watch: { until: number } }).watch.until).toBe(NOW + 1 + 30 * 86_400);
    expect(charges).toHaveLength(2);
    const ext = await w.subscribe({ ...(await sign(owner, { issuedAt: BigInt(NOW + 3) })), extend: true }, {}, NOW + 3);
    expect((ext.body as { watch: { until: number } }).watch.until).toBe(NOW + 1 + 60 * 86_400);
    expect(w.state.watches[watchId(CHAIN, MANAGER, STRATEGY)].payments).toHaveLength(2);
  });

  it("bills per manager and owner: a second strategy rides the paid period, extend moves both", async () => {
    const STRATEGY2 = "think-tank/eth-usdc-static";
    let charged = 0;
    const w = make({
      file: join(dir, "paid2.json"),
      strategies: new StrategyCache(async (id) => ({ ...strategy, id, action: id === STRATEGY2 ? "notify" : "recenter" })),
      priceUsdc: 2,
      payment: {
        terms: { scheme: "x402", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: owner.address },
        charge: async (): Promise<PaymentResult> => (charged++, { ok: true, amount: "2000000", ref: "0xtx", network: "eip155:8453" }),
      },
    });
    snap = snapOf([pos(), pos({ salt: SALT2 })]);
    expect((await w.subscribe(await sign(), {}, NOW)).status).toBe(201);
    expect(charged).toBe(1);
    const second = await w.subscribe(await sign(owner, { strategy: STRATEGY2, positions: [SALT2], issuedAt: BigInt(NOW + 10) }), {}, NOW + 10);
    expect(second.status).toBe(201);
    expect(charged).toBe(1);
    expect((second.body as { watch: { until: number } }).watch.until).toBe(NOW + 30 * 86_400);

    await w.subscribe({ ...(await sign(owner, { strategy: STRATEGY2, positions: [SALT2], issuedAt: BigInt(NOW + 20) })), extend: true }, {}, NOW + 20);
    expect(charged).toBe(2);
    const untils = Object.values(w.state.watches).map((x) => x.until);
    expect(untils).toEqual([NOW + 60 * 86_400, NOW + 60 * 86_400]);

    // A new owner pays for their own period.
    currentOwner = stranger.address;
    const theirs = await w.subscribe(await sign(stranger, { strategy: STRATEGY2, positions: [SALT2], issuedAt: BigInt(NOW + 30) }), {}, NOW + 30);
    expect(theirs.status).toBe(201);
    expect(charged).toBe(3);
  });

  it("shares the owner's signed bindings and active watches with every browser, and forgets on an empty Bind", async () => {
    const STRATEGY2 = "think-tank/eth-usdc-static";
    const w = make({ strategies: new StrategyCache(async (id) => ({ ...strategy, id, title: id })) });
    snap = snapOf([pos(), pos({ salt: SALT2 })]);
    const bind = async (by: typeof owner, positions: Hex[], at: number, strat = STRATEGY2) => {
      const message = { manager: MANAGER, strategy: strat, positions, issuedAt: BigInt(at) };
      const signature = await by.signTypedData({ domain: watchDomain(CHAIN), types: BIND_TYPES, primaryType: "Bind", message });
      return w.bind({ chainId: CHAIN, message: { ...message, issuedAt: String(at) }, signature }, at);
    };
    const shared = async () => ((await w.list(CHAIN, MANAGER, NOW + 50)).body as ManagerWatchView).bindings;

    expect(await shared()).toEqual([]);
    expect((await bind(stranger, [SALT2], NOW)).status).toBe(403);
    const r = await bind(owner, [SALT2], NOW);
    expect(r.status).toBe(200);
    expect(await shared()).toEqual([{ strategy: STRATEGY2, title: STRATEGY2, version: "1.0.0", salt: SALT2.toLowerCase(), poolId: POOL.toLowerCase(), source: "bind", at: NOW }]);
    expect((await bind(owner, [SALT2], NOW)).status).toBe(400); // replay

    // An active watch is a binding too (its pools are filled at subscribe).
    await w.subscribe(await sign(owner, { issuedAt: BigInt(NOW + 5) }), {}, NOW + 5);
    expect((await shared()).map((b) => [b.salt, b.source])).toEqual([
      [SALT2.toLowerCase(), "bind"],
      [SALT.toLowerCase(), "watch"],
    ]);

    // Forget: no positions. The replayed earlier Bind cannot bring it back.
    expect((await bind(owner, [], NOW + 10)).status).toBe(200);
    expect((await shared()).map((b) => b.source)).toEqual(["watch"]);

    // A position outside the strategy's pools is refused, as for a watch.
    snap = snapOf([pos(), pos({ salt: SALT2, poolId: OTHER_POOL })]);
    expect((await bind(owner, [SALT2], NOW + 20)).status).toBe(422);
  });

  it("serves no bindings of a sold manager", async () => {
    const w = make();
    await w.subscribe(await sign(), {}, NOW);
    w.state.bindings["x"] = { id: "x", chainId: CHAIN, manager: MANAGER.toLowerCase() as Address, owner: owner.address.toLowerCase() as Address, strategy: STRATEGY, positions: [{ salt: SALT2, poolId: POOL }], issuedAt: NOW };
    currentOwner = stranger.address;
    expect(((await w.list(CHAIN, MANAGER, NOW + 10)).body as ManagerWatchView).bindings).toEqual([]);
  });

  it("indexes owners from the monitor's reads, and keeps the last owner of a manager it failed to read", async () => {
    const w = make();
    expect(w.ownedBy(owner.address).status).toBe(503);
    await w.cycle(readsOf({ ...snapOf([pos()]), owner: owner.address }), NOW);
    expect(w.ownedBy(owner.address.toUpperCase().replace("0X", "0x"), NOW + 30).body).toEqual({
      source: "monitor",
      managers: [{ chainId: CHAIN, manager: MANAGER, product: "volatile" }],
      indexedAt: NOW,
      ageSec: 30,
    });
    await w.cycle(new Map([[CHAIN, { snaps: [], tokens, failed: [{ manager: MANAGER, error: "x" }], sequencerDown: [] }]]), NOW + 300);
    expect((w.ownedBy(owner.address).body as { managers: unknown[] }).managers).toHaveLength(1);
    expect((w.ownedBy(stranger.address).body as { managers: unknown[] }).managers).toEqual([]);
  });

  it("cancels on the owner's Unwatch signature", async () => {
    const w = make();
    await w.subscribe(await sign(), {}, NOW);
    const message = { manager: MANAGER, strategy: STRATEGY, issuedAt: BigInt(NOW + 5) };
    const signature = await owner.signTypedData({ domain: watchDomain(CHAIN), types: UNWATCH_TYPES, primaryType: "Unwatch", message });
    const r = await w.cancel({ chainId: CHAIN, message: { ...message, issuedAt: String(NOW + 5) }, signature }, NOW + 5);
    expect(r.status).toBe(200);
    expect(((await w.list(CHAIN, MANAGER, NOW + 6)).body as { watches: unknown[] }).watches).toEqual([]);
  });

  it("keeps the paid period through Turn off: on again before it ends is free, after it ends is charged (task_239)", async () => {
    const T = NOW + 30 * 86_400;
    let charged = 0;
    const w = make({
      file: join(dir, "paid239.json"),
      priceUsdc: 2,
      payment: {
        terms: { scheme: "x402", network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", payTo: owner.address },
        charge: async (): Promise<PaymentResult> => (charged++, { ok: true, amount: "2000000", ref: "0xtx", network: "eip155:8453" }),
      },
    });
    const unwatch = async (at: number) => {
      const message = { manager: MANAGER, strategy: STRATEGY, issuedAt: BigInt(at) };
      const signature = await owner.signTypedData({ domain: watchDomain(CHAIN), types: UNWATCH_TYPES, primaryType: "Unwatch", message });
      return w.cancel({ chainId: CHAIN, message: { ...message, issuedAt: String(at) }, signature }, at);
    };
    const until = (r: { body: unknown }) => (r.body as { watch: { until: number } }).watch.until;

    const first = await w.subscribe(await sign(), {}, NOW);
    expect(first.status).toBe(201);
    expect(charged).toBe(1);
    expect(until(first)).toBe(T);

    expect((await unwatch(NOW + 86_400)).status).toBe(200);
    const again = await w.subscribe(await sign(owner, { issuedAt: BigInt(NOW + 86_400 + 10) }), {}, NOW + 86_400 + 10);
    expect(again.status).toBe(201);
    expect(charged).toBe(1);
    expect(until(again)).toBe(T);
    expect(w.state.watches[watchId(CHAIN, MANAGER, STRATEGY)].payments).toHaveLength(1);

    // Off and on once more: the carried payment still marks the period as paid.
    expect((await unwatch(NOW + 2 * 86_400)).status).toBe(200);
    expect(until(await w.subscribe(await sign(owner, { issuedAt: BigInt(NOW + 2 * 86_400 + 10) }), {}, NOW + 2 * 86_400 + 10))).toBe(T);
    expect(charged).toBe(1);

    // Someone else's cancelled paid watch on the manager is not this owner's period.
    expect((await unwatch(NOW + 3 * 86_400)).status).toBe(200);
    currentOwner = stranger.address;
    expect((await w.subscribe(await sign(stranger, { issuedAt: BigInt(NOW + 3 * 86_400 + 10) }), {}, NOW + 3 * 86_400 + 10)).status).toBe(201);
    expect(charged).toBe(2);
    currentOwner = owner.address;

    const later = await w.subscribe(await sign(owner, { issuedAt: BigInt(T + 10) }), {}, T + 10);
    expect(later.status).toBe(201);
    expect(charged).toBe(3);
    expect(until(later)).toBe(T + 10 + 30 * 86_400);
  });

  // ─────────────── task_247: deep tests ───────────────

  const paidGate = (charge: () => Promise<PaymentResult>) => ({
    terms: { scheme: "x402" as const, network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" as Address, payTo: owner.address },
    charge,
  });

  it("charges once when two Turn-ons for one manager race (task_247)", async () => {
    const STRATEGY2 = "think-tank/eth-usdc-static";
    let charged = 0;
    const w = make({
      file: join(dir, "race.json"),
      strategies: new StrategyCache(async (id) => ({ ...strategy, id })),
      priceUsdc: 2,
      payment: paidGate(async () => {
        charged++;
        await new Promise((r) => setTimeout(r, 20)); // settle takes a while on chain
        return { ok: true, amount: "2000000", ref: `0xtx${charged}`, network: "eip155:8453", nonce: `eip155:8453:${owner.address}:0x${String(charged).padStart(64, "0")}` };
      }),
    });
    const [a, b] = await Promise.all([w.subscribe(await sign(), {}, NOW), w.subscribe(await sign(owner, { strategy: STRATEGY2, issuedAt: BigInt(NOW + 1) }), {}, NOW + 1)]);
    expect([a.status, b.status].sort()).toEqual([201, 201]);
    expect(charged).toBe(1);
  });

  it("does not let one payment buy two periods (task_247)", async () => {
    const MANAGER2 = "0x00000000000000000000000000000000000000aa" as Address;
    const receipt: PaymentResult = { ok: true, amount: "2000000", ref: "authorization:0x01", network: "eip155:8453", nonce: `eip155:8453:${owner.address.toLowerCase()}:0x${"01".padStart(64, "0")}` };
    const w = make({ file: join(dir, "replay.json"), priceUsdc: 2, payment: paidGate(async () => receipt) });
    expect((await w.subscribe(await sign(), {}, NOW)).status).toBe(201);
    const again = await w.subscribe(await sign(owner, { manager: MANAGER2, issuedAt: BigInt(NOW + 1) }), {}, NOW + 1);
    expect(again.status).toBe(409);
    expect(Object.keys(w.state.watches)).toHaveLength(1);
  });

  it("stores each position once (task_247)", async () => {
    const w = make();
    const r = await w.subscribe(await sign(owner, { positions: [SALT, SALT.toUpperCase().replace("0X", "0x")] }), {}, NOW);
    expect(r.status).toBe(201);
    expect(w.state.watches[watchId(CHAIN, MANAGER, STRATEGY)].positions).toEqual([SALT.toLowerCase()]);
  });

  it("refuses a Watch signature for another chain, and an Unwatch or Bind passed off as a Watch (task_247)", async () => {
    const w = make();
    const message = { manager: MANAGER, strategy: STRATEGY, positions: [SALT], mode: "owner", issuedAt: BigInt(NOW) };
    const other = await owner.signTypedData({ domain: watchDomain(8453), types: WATCH_TYPES, primaryType: "Watch", message: message as never });
    expect((await w.subscribe({ chainId: CHAIN, message: { ...message, issuedAt: String(NOW) }, signature: other }, {}, NOW)).status).toBe(403);
    const asBind = await owner.signTypedData({ domain: watchDomain(CHAIN), types: BIND_TYPES, primaryType: "Bind", message: { manager: MANAGER, strategy: STRATEGY, positions: [SALT], issuedAt: BigInt(NOW) } });
    expect((await w.subscribe({ chainId: CHAIN, message: { ...message, issuedAt: String(NOW) }, signature: asBind }, {}, NOW)).status).toBe(403);
    expect((await w.subscribe({ chainId: 1, message: { ...message, issuedAt: String(NOW) }, signature: other }, {}, NOW)).status).toBe(400);
    expect((await w.subscribe({ chainId: CHAIN, message: { ...message, issuedAt: String(NOW + 601) }, signature: other }, {}, NOW)).status).toBe(400);
  });

  it("answers a manager it cannot read as 404 or 502, never a watch (task_247)", async () => {
    const w = make({ readManager: async () => ({ error: "rpc down" }) });
    const r = await w.subscribe(await sign(), {}, NOW);
    expect(r).toMatchObject({ status: 502, body: { error: expect.stringMatching(/rpc down/) } });
    const gone = make({ file: join(dir, "gone.json") });
    const noOwner = { ...client, readContract: async () => { throw new Error("revert"); } };
    const w2 = make({ file: join(dir, "gone2.json"), clientFor: () => noOwner });
    expect((await w2.subscribe(await sign(), {}, NOW)).status).toBe(404);
    expect(Object.keys(gone.state.watches)).toHaveLength(0);
  });

  it("keeps a torn state file aside instead of starting over on top of it (task_247)", async () => {
    const file = join(dir, "torn.json");
    const w = make({ file });
    await w.subscribe(await sign(), {}, NOW);
    w.save(); // `.prev` is the copy before the last write
    writeFileSync(file, "{\"version\":1,\"watc");
    expect(Object.keys(make({ file }).state.watches)).toHaveLength(1); // the previous copy
    writeFileSync(`${file}.prev`, "garbage");
    const fresh = make({ file });
    expect(fresh.state.watches).toEqual({});
    fresh.save();
    expect(readdirSync(dir).some((f) => f.startsWith("torn.json.corrupt-"))).toBe(true);
  });
});

