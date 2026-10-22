import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PoolFacts, PoolView } from "@/lib/data/poolView";
import type { PoolDay } from "@/lib/data/pools";
import { fromWireState, type WirePoolChainState } from "@/lib/data/poolState";
import { fromWirePool, type WirePoolStats } from "@/lib/data/poolCache";
import type { PoolApr } from "@/lib/data/poolApr";

// The one screen the visual suite could not make deterministic (task_096 left it out on purpose):
// the pool page is server-rendered from the subgraph and the gateway, which `page.route` in the
// browser never sees. Its baseline therefore followed the upstream of the day — a full card when
// the mainnet index answered, the partial fallback when it did not, and a 2 px wobble from the day
// table in between. Three pipelines in a row went red on it for nothing, and `allow_failure` hid
// them (task_085).
//
// Under NEXT_PUBLIC_E2E=1 — the flag the suite builds with, never set in a production image — the
// page reads a recorded view from `e2e/fixtures/pool-page.json` instead. The record is real and whole,
// so the card has the height a live pool has. Since task_189 it is the gateway's per-pool record
// (`facts` + `days`) — the card a live pool now renders; a reserve-shaped record (`pool`) still works.
// Anything else — a missing file, a production build — falls through to the live path.
const FIXTURE = join(process.cwd(), "e2e", "fixtures", "pool-page.json");

export function e2ePoolView(): PoolView | undefined {
  if (process.env.NEXT_PUBLIC_E2E !== "1") return undefined;
  try {
    const raw = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
      pool?: WirePoolStats | null;
      apr?: PoolApr;
      facts?: PoolFacts;
      days?: PoolDay[];
      state?: WirePoolChainState;
    };
    return {
      pool: raw.pool ? fromWirePool(raw.pool) : null,
      ...(raw.apr ? { apr: raw.apr } : {}),
      ...(raw.facts ? { facts: raw.facts } : {}),
      ...(raw.state ? { state: fromWireState(raw.state) } : {}),
      ...(raw.days ? { days: raw.days, daysSource: raw.pool ? ("subgraph" as const) : ("gateway" as const) } : {}),
    };
  } catch {
    return undefined;
  }
}
