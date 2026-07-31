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
  // The agent-skill artifacts generated into public/ by `prebuild` (scripts/gen-agent-dist.mjs). Files in
  // public/ otherwise go out as `max-age=0`, so every `/plugin marketplace add` and every zip download
  // revalidates through Cloudflare; five minutes is enough to absorb a burst without delaying a release.
  // Deliberately NOT `immutable`: `-latest.zip` and the catalog both change in place.
  async headers() {
    return [
      {
        source: "/.claude-plugin/marketplace.json",
        headers: [
          { key: "Cache-Control", value: "public, max-age=300" },
          // Read by CLIs and fetched cross-origin by nothing in particular — but a plugin catalog is
          // public data by definition, and a CORS failure here is invisible and confusing.
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        source: "/skills/:file*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=300" },
          // Same reasoning as the catalog: a published skill archive is public by definition, and without
          // this a browser-side `fetch()` of it fails for no reason anyone can see. (Cloudflare currently
          // re-writes the max-age here to 14400 via a Cache Rule — origin says 300.)
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
    ];
  },
};

export default nextConfig;
