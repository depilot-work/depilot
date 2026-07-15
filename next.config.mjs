/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Self-contained server bundle (.next/standalone) for a minimal production Docker image.
  output: "standalone",
  // Turbopack is the default builder as of Next 16. The optional deps the old webpack config
  // stubbed to `false` (@react-native-async-storage/async-storage, pino-pretty — pulled in
  // transitively by wagmi/connectors) are guarded optional requires that Turbopack resolves
  // without a shim; the ox/tempo "Critical dependency" warning was webpack-specific and does not
  // surface under Turbopack. An explicit (empty) turbopack config also silences the migration notice.
  turbopack: {},
};

export default nextConfig;
