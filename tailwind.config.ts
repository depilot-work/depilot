import type { Config } from "tailwindcss";

// Dark "DeFi terminal" palette. Kept minimal; shadcn/ui can layer on top later.
const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#0a0c10",
        panel: "#11151c",
        "panel-2": "#161b24",
        border: "#222a36",
        muted: "#7d8694",
        fg: "#e6edf3",
        accent: "#37e0a6", // teal — primary actions / in-range
        warn: "#f0b429",
        danger: "#ff5d5d", // P&L down / out-of-range
        up: "#37e0a6",
        down: "#ff5d5d",
      },
      fontFamily: {
        mono: ["var(--font-mono)", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
        sans: ["var(--font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
      },
    },
  },
  plugins: [],
};

export default config;
