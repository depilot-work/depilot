import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

// eslint-config-next 16 ships a native flat config (an array), imported directly — the older
// FlatCompat("next/core-web-vitals") bridge is incompatible with it (circular-structure error).
const config = [
  // A config object with only `ignores` is treated as global ignores. Ports the previous
  // .eslintrc.json `ignorePatterns`.
  {
    ignores: [
      "node_modules/",
      ".next/",
      "coverage/",
      "analytics/",
      "e2e/",
      "abi/",
      "mcp/dist/", // generated esbuild bundle (inlined third-party code)
    ],
  },
  ...nextCoreWebVitals,
];

export default config;
