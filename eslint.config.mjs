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
    ],
  },
  ...nextCoreWebVitals,
  // eslint-config-next 16 pulls in eslint-plugin-react-hooks v6, whose React-Compiler-aware rules
  // are new *errors* that did not exist in the pre-upgrade baseline. Keep them as warnings so the
  // Next-16 upgrade stays lint-behaviour-neutral (CI green); fixing these hand-written effect/memo
  // patterns is tracked as separate cleanup, not part of the framework bump.
  {
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
      "react-hooks/refs": "warn",
    },
  },
];

export default config;
