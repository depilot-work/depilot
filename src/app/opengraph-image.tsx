import { ImageResponse } from "next/og";
import { APP_NAME, APP_SUMMARY } from "@config/app";

export const alt = `${APP_NAME} — ${APP_SUMMARY}`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Branded social card (1200×630), code-generated so there's no binary asset to maintain.
export default function Image() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "80px",
          background: "linear-gradient(135deg, #0A0C10 0%, #0C0F14 55%, #08140F 100%)",
          color: "#E8EEF2",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
          <div
            style={{
              width: 56,
              height: 56,
              borderRadius: 16,
              background: "linear-gradient(135deg, #4AFEBF, #34E3AC)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#03110C",
              fontSize: 38,
              fontWeight: 800,
            }}
          >
            u
          </div>
          <div style={{ fontSize: 40, fontWeight: 800, color: "#34E3AC", letterSpacing: -1 }}>{APP_NAME}</div>
        </div>
        <div style={{ marginTop: 36, fontSize: 64, fontWeight: 800, lineHeight: 1.1, letterSpacing: -2, maxWidth: 900 }}>
          Keep stablecoins safe and earn on Uniswap v4
        </div>
        <div style={{ marginTop: 28, fontSize: 30, color: "#9AA7B0", maxWidth: 920 }}>
          An NFT-owned vault for stablecoin fees you compound in one transaction — or any Uniswap v4 pair with a Volatile manager. Ethereum, Unichain, Arbitrum, Base.
        </div>
      </div>
    ),
    { ...size },
  );
}
