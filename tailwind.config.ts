import type { Config } from "tailwindcss";

// unisafe redesign tokens (tasks/design_handoff_unisafe_redesign/README.md). Dark, mint accent.
const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#0A0C10",
        s1: "#101319", // surface 1 — cards
        s2: "#161A22", // surface 2 — inputs, chips
        s3: "#1D222C", // surface 3 — tracks, hover
        line: "rgba(255,255,255,0.07)", // hairline
        line2: "rgba(255,255,255,0.11)", // stronger
        tx: "#EAEEF4", // primary text
        tx2: "#9AA4B2", // secondary
        tx3: "#626C7A", // tertiary / labels
        accent: "#34E3AC",
        "accent-soft": "rgba(52,227,172,0.12)",
        "accent-line": "rgba(52,227,172,0.30)",
        warn: "#FFC76B",
        danger: "#FF7A7A",

        // Back-compat aliases (existing components use these names) → mapped to new tokens.
        panel: "#101319", // = s1
        "panel-2": "#161A22", // = s2
        border: "rgba(255,255,255,0.07)", // = line
        muted: "#9AA4B2", // = tx2
        fg: "#EAEEF4", // = tx
        "accent-2": "#34E3AC", // flat accent now (legacy gradient end)
        up: "#34E3AC",
        down: "#FF7A7A",
      },
      fontFamily: {
        display: ["var(--font-display)", "ui-sans-serif", "system-ui", "sans-serif"],
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
      },
      borderRadius: {
        card: "16px",
        modal: "22px",
      },
    },
  },
  plugins: [],
};

export default config;
