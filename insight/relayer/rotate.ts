import { closeSync, constants, existsSync, openSync, unlinkSync } from "node:fs";
import { formatEther, type Address, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { nextKey, promoteNextKey, readKey } from "./key.js";
import { errText, GAS_HEADROOM_DEN, GAS_HEADROOM_NUM, type RelayerClient } from "./price.js";
import { loadState } from "./store.js";

/**
 * Key rotation (task_249, stage 2) — a CLI subcommand, never HTTP:
 *
 *   docker exec lp_relayer_prod node relayer.mjs rotate
 *
 * 1. takes the rotation lock (`/data/rotating`): the running service stops quoting and creating;
 * 2. waits out a grace period (a create past the lock check may still be settling), then until nothing is
 *    in flight and no paid operation is unsent;
 * 3. makes the next key (relayer.next.key, same exclusive write as the first one);
 * 4. on every chain, prepares (signs, does not send) the whole balance minus the transfer's own estimated fee
 *    from the old key to the new one; if any chain cannot be prepared, stops with nothing moved. Then sends
 *    them one chain at a time, waiting for each receipt;
 * 5. renames the old key to retired-<time>-<address>.key and the next one into its place, drops the lock.
 * The service notices the new address on its next status tick and exits; `restart: always` brings it back
 * on the new key. A rotation stopped half way is re-run: step 3 reuses the same next key.
 *
 * The sweep below is the only signature outside signCreate, and it can sign only one thing: a plain value
 * transfer, no data, to the next key's address.
 */

export type RotateDeps = {
  keyFile: string;
  stateFile: string;
  lockFile: string;
  clients: Map<number, RelayerClient & { estimateTransferL1Fee?(args: { account: Address; to: Address }): Promise<bigint> }>;
  log?: (s: string) => void;
  sleep?: (ms: number) => Promise<void>;
  waitSec?: number;
  /** Seconds after taking the lock before looking: a create that passed the lock check just before may still be settling (≤ 60 s). */
  graceSec?: number;
};

type SweepClient = RotateDeps["clients"] extends Map<number, infer C> ? C : never;
export type PreparedSweep = { raw: Hex; value: bigint; gas: bigint };

/**
 * Signs (does not send) the sweep on one chain. The gas limit is the node's estimate for a plain transfer
 * × 1.2 — Arbitrum's estimate carries its L1 part, so it is above 21 000 there; the OP-stack L1 fee is
 * reserved on top. undefined when the balance does not cover the fee; throws when the chain cannot be read.
 */
export async function prepareSweep(old: PrivateKeyAccount, to: Address, chainId: number, client: SweepClient): Promise<PreparedSweep | undefined> {
  const [balance, fees, nonce] = await Promise.all([
    client.getBalance({ address: old.address }),
    client.estimateFeesPerGas(),
    client.getTransactionCount({ address: old.address, blockTag: "pending" }),
  ]);
  if (balance <= 0n) return undefined;
  // value 0: a plain transfer to an EOA costs the same gas whatever the value, and the node then checks nothing against the balance
  const est = await client.estimateGas({ account: old.address, to, data: "0x", value: 0n });
  const gas = (est * GAS_HEADROOM_NUM) / GAS_HEADROOM_DEN;
  const l1 = (await client.estimateTransferL1Fee?.({ account: old.address, to }).catch(() => 0n)) ?? 0n;
  const maxFee = fees.maxFeePerGas * 2n;
  const fee = gas * maxFee + l1 * 2n;
  const value = balance - fee;
  if (value <= 0n) return undefined;
  const raw = await old.signTransaction({ type: "eip1559", chainId, to, value, gas, maxFeePerGas: maxFee, maxPriorityFeePerGas: fees.maxPriorityFeePerGas > maxFee ? maxFee : fees.maxPriorityFeePerGas, nonce });
  return { raw, value, gas };
}

export async function sweep(old: PrivateKeyAccount, to: Address, chainId: number, client: SweepClient): Promise<Hex | undefined> {
  const p = await prepareSweep(old, to, chainId, client);
  return p ? client.sendRawTransaction({ serializedTransaction: p.raw }) : undefined;
}

export async function rotate(d: RotateDeps): Promise<{ from: Address; to: Address; retired: string; txs: Record<number, Hex | null> }> {
  const log = d.log ?? console.log;
  const sleep = d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  let fd: number;
  try {
    fd = openSync(d.lockFile, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  } catch {
    throw new Error(`${d.lockFile} exists: another rotation is running (or one crashed — check, then remove the file)`);
  }
  closeSync(fd);
  try {
    // 2. quiet — after the grace, so a create already past the lock check has recorded itself
    log(`lock taken; waiting ${d.graceSec ?? 90}s for creations already under way…`);
    await sleep((d.graceSec ?? 90) * 1000);
    const deadline = Date.now() + (d.waitSec ?? 180) * 1000;
    for (;;) {
      const s = loadState(d.stateFile);
      const busy = Object.keys(s.inflight).length + Object.values(s.ops).filter((o) => o.status === "paid" || o.status === "sent").length;
      if (!busy) break;
      if (Date.now() > deadline) throw new Error(`${busy} operation(s) still in flight; rotation aborted, nothing moved`);
      log(`waiting for ${busy} operation(s) to finish…`);
      await sleep(2_000);
    }
    const old = readKey(d.keyFile);
    const next = nextKey(d.keyFile);
    log(`rotating ${old.address} → ${next.address}`);
    // every chain signed before the first send: one that cannot be prepared leaves all balances where they are
    const prepared = new Map<number, PreparedSweep | undefined>();
    for (const [chainId, client] of d.clients) {
      try {
        prepared.set(chainId, await prepareSweep(old, next.address, chainId, client));
      } catch (e) {
        throw new Error(`chain ${chainId}: sweep cannot be prepared (${errText(e)}); rotation aborted, nothing moved, old key kept`);
      }
    }
    const txs: Record<number, Hex | null> = {};
    for (const [chainId, client] of d.clients) {
      const p = prepared.get(chainId);
      if (!p) {
        txs[chainId] = null;
        log(`chain ${chainId}: nothing to move`);
        continue;
      }
      const hash = await client.sendRawTransaction({ serializedTransaction: p.raw });
      txs[chainId] = hash;
      log(`chain ${chainId}: sweep ${hash}`);
      for (let i = 0; i < 120; i++) {
        const r = await client.getTransactionReceipt({ hash }).catch(() => null);
        if (r) {
          if (r.status !== "success") throw new Error(`chain ${chainId}: sweep ${hash} reverted; old key kept`);
          break;
        }
        await sleep(2_000);
      }
      const left = await client.getBalance({ address: old.address });
      log(`chain ${chainId}: old key keeps ${formatEther(left)} ETH (the transfer's fee headroom)`);
    }
    const { retired, account } = promoteNextKey(d.keyFile);
    log(`done: ${account.address} is the relayer; ${old.address} retired to ${retired}. The service restarts itself on the new key.`);
    return { from: old.address, to: account.address, retired, txs };
  } finally {
    if (existsSync(d.lockFile)) unlinkSync(d.lockFile);
  }
}
