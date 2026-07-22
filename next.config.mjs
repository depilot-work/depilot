/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Self-contained server bundle (.next/standalone) for the minimal production Docker image — enabled
  // ONLY when the Docker builder sets NEXT_STANDALONE=1. A standalone build is not served by
  // `next start` (it 404s every /_next/static chunk → the page never hydrates), which would silently
  // break the local Playwright visual harness (npm run start:e2e). Plain local builds stay
  // non-standalone so `next start` serves static assets correctly.
  ...(process.env.NEXT_STANDALONE ? { output: "standalone" } : {}),
  // Turbopack is the default builder as of Next 16. The optional deps the old webpack config
  // stubbed to `false` (@react-native-async-storage/async-storage, pino-pretty — pulled in
  // transitively by wagmi/connectors) are guarded optional requires that Turbopack resolves
  // without a shim; the ox/tempo "Critical dependency" warning was webpack-specific and does not
  // surface under Turbopack. An explicit (empty) turbopack config also silences the migration notice.
  turbopack: {},
};

export default nextConfig;
