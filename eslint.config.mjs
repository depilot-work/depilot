import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Bridge Next's shareable config (still authored in eslintrc form) into flat config.
const compat = new FlatCompat({ baseDirectory: __dirname });

const config = [
  // Ports the previous .eslintrc.json `ignorePatterns`. In flat config, a config
  // object with only `ignores` is treated as global ignores.
  {
    ignores: [
      "node_modules/",
      ".next/",
      "coverage/",
      "analytics/",
      "e2e/",
      "abi/",
    ],
  },
  ...compat.extends("next/core-web-vitals"),
];

export default config;
