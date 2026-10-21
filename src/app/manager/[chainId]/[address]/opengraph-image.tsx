import { ImageResponse } from "next/og";
import { isAddress } from "viem";
import { getManagerMeta } from "@/lib/server/managerMeta";
import { shortAddr } from "@/lib/format";
import { APP_NAME } from "@config/app";

export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "unisafe stablecoin manager";

// Per-manager social card built from the Manager's on-chain metadata (its NFT name, chain, address).
export default async function Image(props: { params: Promise<{ chainId: string; address: string }> }) {
  const params = await props.params;
  const chainId = Number(params.chainId);
  const meta = await getManagerMeta(chainId, params.address);
  // Defence in depth (task_153, GHSA-vcvr-r3jv-pc5j: RCE in Node `ImageResponse` from attacker-controlled
  // content). This public route renders `name()` of ANY contract at the address in the URL. Print it only
  // for a manager our descriptor answered for (`stats` present), cut to printable characters and a
  // bounded length; print the address only when it is one. Patched `next` is the fix — this is the
  // second wall, so a future renderer bug cannot be reached with a contract name either.
  const title = (meta.stats && printable(meta.name)) || "Stablecoin LP Manager";
  const sub = `${meta.chainName ?? `chain ${chainId}`}${isAddress(params.address) ? ` · ${shortAddr(params.address)}` : ""}`;
  // Portfolio figures straight from the NFT metadata attributes (null → keep the static tagline).
  //
  // "Est. APR" used to be the third tile and was dropped in task_075. It came from the descriptor's
  // on-chain figure, which annualizes only the fees a position has NOT yet collected — so it falls to
  // near zero the moment an operator collects, reinvests or recenters, and then climbs back. That is
  // defensible inside the artwork, where it sits next to "~" and the FAQ explains it; on a social
  // card, which is the one surface a stranger sees without any context, it is a number that says
  // "this manager earns nothing" every time the manager does its job.
  //
  // The honest replacement — fees actually earned — is not built here on purpose: this route renders
  // an image and must never be slow or throw, and that figure needs the index, a lens read and
  // prices. `getManagerMeta` already drops all three tiles on any hiccup, so adding fragile work
  // would trade a misleading number for a frequently missing one. Two true tiles beat three.
  // v2.2's descriptor splits value into liquidity and unclaimed fees, and omits both when it cannot
  // price every position — then the card shows the count alone rather than a partial sum.
  const stats = meta.stats
    ? [
        { label: "Positions", value: String(meta.stats.positions) },
        ...(meta.stats.liquidityUsdLabel !== undefined ? [{ label: "Liquidity", value: `$${meta.stats.liquidityUsdLabel}` }] : []),
        ...(meta.stats.feesUsdLabel !== undefined ? [{ label: "Unclaimed fees", value: `$${meta.stats.feesUsdLabel}` }] : []),
      ]
    : null;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "72px 80px",
          background: "linear-gradient(135deg, #0A0C10 0%, #0C0F14 55%, #08140F 100%)",
          color: "#E8EEF2",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <div
            style={{
              width: 48,
              height: 48,
              borderRadius: 14,
              background: "linear-gradient(135deg, #4AFEBF, #34E3AC)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#03110C",
              fontSize: 32,
              fontWeight: 800,
            }}
          >
            u
          </div>
          <div style={{ fontSize: 32, fontWeight: 800, color: "#34E3AC" }}>{APP_NAME}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 26, color: "#34E3AC", fontWeight: 700 }}>Stablecoin LP Manager</div>
          <div style={{ marginTop: 14, fontSize: 68, fontWeight: 800, lineHeight: 1.05, letterSpacing: -2, maxWidth: 1040 }}>
            {title}
          </div>
          <div style={{ marginTop: 22, fontSize: 30, color: "#9AA7B0" }}>{sub}</div>
        </div>

        {stats ? (
          <div style={{ display: "flex", gap: 64 }}>
            {stats.map((s) => (
              <div key={s.label} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                <div style={{ fontSize: 22, color: "#9AA7B0", textTransform: "uppercase", letterSpacing: 1 }}>
                  {s.label}
                </div>
                <div style={{ fontSize: 46, fontWeight: 800, color: "#34E3AC" }}>{s.value}</div>
              </div>
            ))}
          </div>
        ) : (
          <div style={{ fontSize: 24, color: "#9AA7B0" }}>
            NFT-owned vault earning auto-compounding fees on Uniswap v4.
          </div>
        )}
      </div>
    ),
    { ...size },
  );
}

/** Letters, digits, punctuation and spaces only (no controls, no markup), at most 80 characters. */
function printable(s: string | null | undefined): string {
  return (s ?? "").replace(/[^\p{L}\p{N}\p{P}\p{Zs}]/gu, "").replace(/[<>]/g, "").trim().slice(0, 80);
}
