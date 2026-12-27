import type { MetadataRoute } from "next";
import { APP_DESCRIPTION, APP_NAME } from "@config/app";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${APP_NAME} — Stable & Volatile LP managers on Uniswap v4`,
    short_name: APP_NAME,
    description: APP_DESCRIPTION,
    start_url: "/",
    display: "standalone",
    background_color: "#0C0F14",
    theme_color: "#0C0F14",
    icons: [
      { src: "/icon.svg", type: "image/svg+xml", sizes: "any" },
      { src: "/apple-icon.png", type: "image/png", sizes: "180x180" },
    ],
  };
}
