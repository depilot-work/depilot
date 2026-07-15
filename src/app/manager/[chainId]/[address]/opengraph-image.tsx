import { ImageResponse } from "next/og";
import { getManagerMeta } from "@/lib/server/managerMeta";
import { shortAddr } from "@/lib/format";
import { APP_NAME } from "@config/app";

export const runtime = "nodejs";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "unisafe stablecoin manager";

// Per-manager social card built from the Manager's on-chain metadata (its NFT name, chain, address).
export default async function Image(props: { params: Promise<{ chainId: string; address: string }> }) {
  const params = await props.params;
  const chainId = Number(params.chainId);
  const meta = await getManagerMeta(chainId, params.address);
  const title = meta.name || "Stablecoin LP Manager";
  const sub = `${meta.chainName ?? `chain ${chainId}`} · ${shortAddr(params.address)}`;
  // Portfolio figures straight from the NFT metadata attributes (null → keep the static tagline).
  const stats = meta.stats
    ? [
        { label: "Positions", value: String(meta.stats.positions) },
        { label: "Total value", value: `$${meta.stats.totalUsdLabel}` },
        { label: "Est. APR", value: `${(meta.stats.aprBps / 100).toFixed(2)}%` },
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
