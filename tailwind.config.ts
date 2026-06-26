import type { Config } from "tailwindcss";

// Envelop brand palette (from design/main-app-wrapper scss/_vars.scss). Dark, mint-green accent.
const config: Config = {
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "#080808", // --gray-60
        panel: "#141616", // --gray-50
        "panel-2": "#1E2121", // --gray-40
        border: "#343D3D", // --gray-30
        muted: "#ACBEC0", // --gray-20
        fg: "#FFFFFF",
        accent: "#4AFEBF", // --green-20 — primary actions / in-range
        "accent-2": "#51EEDA", // --green-30 — CTA gradient end
        warn: "#F2994A", // $orange
        danger: "#D84747", // $red — P&L down / out-of-range
        up: "#49DF6A", // --green-10
        down: "#D84747",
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
