/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Self-contained server bundle (.next/standalone) for a minimal production Docker image.
  output: "standalone",
  // Linting is a dedicated CI gate (the `test` job runs `npm run lint`), so keep it out of the
  // production `next build` to keep the Docker image build fast and decoupled from lint.
  eslint: { ignoreDuringBuilds: true },
  webpack: (config) => {
    // @metamask/sdk (pulled in transitively by wagmi/connectors) optionally requires a
    // React Native storage module that doesn't exist in a web build. Alias it away.
    config.resolve.alias = {
      ...config.resolve.alias,
      "@react-native-async-storage/async-storage": false,
      "pino-pretty": false,
    };
    // Benign "Critical dependency" from ox/tempo (pulled in by viem/chains barrel).
    config.ignoreWarnings = [...(config.ignoreWarnings ?? []), { module: /ox\/_esm\/tempo/ }];
    return config;
  },
};

export default nextConfig;
