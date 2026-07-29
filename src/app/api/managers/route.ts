import { NextResponse } from "next/server";
import { isAddress, type Address } from "viem";
import { fetchOwnedManagers } from "@/lib/data/envelopOracle";

// Manager discovery through the Envelop oracle. The browser GETs /api/managers?owner=0x…; one
// request replaces scanning each factory's whole log history (279 `eth_getLogs` on Arbitrum alone —
// see lib/data/managers.ts) and covers every indexed chain at once.
//
// Proxied rather than called from the browser even though the upstream is public and CORS-open: this
// is the single place the undocumented response shape is normalised, and if the endpoint ever needs
// a key or a different host it becomes an env change instead of a client release.
//
// The contract with the client is two-valued and the distinction matters. `unsupported` means "this
// route could not answer — go scan the logs"; an empty `managers` array with `source: "oracle"` is a
// real answer meaning the wallet owns none. Collapsing the two would either tell people they have no
// managers when the oracle is down, or run the expensive scan for everyone who genuinely has none.

export const runtime = "nodejs";

export async function GET(req: Request) {
  const owner = new URL(req.url).searchParams.get("owner");
  if (!owner || !isAddress(owner)) {
    return NextResponse.json({ error: "missing or invalid ?owner" }, { status: 400 });
  }

  try {
    const managers = await fetchOwnedManagers(owner as Address);
    return NextResponse.json(
      // bigint does not survive JSON; the client only needs it as an opaque value.
      {
        source: "oracle" as const,
        managers: managers.map((m) => ({ ...m, blockNumber: m.blockNumber?.toString() })),
        updatedAt: Date.now(),
      },
      // Per-wallet data: brief client reuse, never a shared/CDN cache.
      { headers: { "cache-control": "private, max-age=30" } },
    );
  } catch (e) {
    // A 200 on purpose: the caller has a working fallback, and this is not a server fault worth
    // surfacing as a failed request on every load while the upstream is down.
    return NextResponse.json(
      {
        source: "unsupported" as const,
        reason: e instanceof Error ? e.message : "oracle request failed",
        managers: [],
      },
      { headers: { "cache-control": "no-store" } },
    );
  }
}
