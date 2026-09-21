import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PoolView } from "@/lib/data/poolView";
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
// page reads a recorded `/api/pool` answer from `e2e/fixtures/pool-page.json` instead. The record is
// real (Arbitrum USDC/USDT, 14 day rows) and whole, so the card has the height a live pool has.
// Anything else — a missing file, a production build — falls through to the live path.
const FIXTURE = join(process.cwd(), "e2e", "fixtures", "pool-page.json");

export function e2ePoolView(): PoolView | undefined {
  if (process.env.NEXT_PUBLIC_E2E !== "1") return undefined;
  try {
    const raw = JSON.parse(readFileSync(FIXTURE, "utf8")) as { pool: WirePoolStats | null; apr?: PoolApr };
    return { pool: raw.pool ? fromWirePool(raw.pool) : null, apr: raw.apr };
  } catch {
    return undefined;
  }
}
