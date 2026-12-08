/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // No `x-powered-by: Next.js` — it tells a scanner which advisories to try and tells a user nothing (task_159).
  poweredByHeader: false,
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
  // React Compiler. The lint half of it was already on — eslint-plugin-react-hooks 7 (via
  // eslint-config-next) contributes the compiler ruleset, and three components carry API designs
  // whose only justification is avoiding a bailout: PositionCard's props, and the primitive-return
  // shape of SplitBar and DivergingBars. So the codebase was paying the compiler's design cost and
  // taking none of its benefit, because the transform itself was never enabled. Now it is: the
  // constraints are already met and the linter keeps them met.
  reactCompiler: true,
  // The agent-skill artifacts generated into public/ by `prebuild` (scripts/gen-agent-dist.mjs). Files in
  // public/ otherwise go out as `max-age=0`, so every `/plugin marketplace add` and every zip download
  // revalidates through Cloudflare; five minutes is enough to absorb a burst without delaying a release.
  // Deliberately NOT `immutable`: `-latest.zip` and the catalog both change in place.
  async headers() {
    return [
      {
        // Nothing embeds this dApp — only the injected wallet connector is wired, no Safe App, and GTM
        // Preview opens its own window — so no site may frame it: the withdraw/deposit/allocate screens in
        // an invisible iframe are a clickjacking surface onto a wallet prompt (task_159). Only
        // frame-ancestors, not a full CSP: a whole policy over GTM, wagmi, Next's inline scripts and five
        // RPC origins is its own piece of work. No HSTS: the owner left HTTPS enforcement alone on
        // 2026-09-17 and HSTS is the same decision. Next merges every matching rule, so the rules below
        // keep their Cache-Control and CORS.
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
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
        // The discovery index must never outlive the archive it names: only the current version is
        // hosted, so an index cached past a deploy points at a zip that is gone. Revalidate every time;
        // the archive itself is named by version and never changes under that name.
        source: "/.well-known/agent-skills/index.json",
        headers: [
          { key: "Cache-Control", value: "no-cache" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        // The hosted MCP server card (task_172) — a copy of insight/server.json. Short cache: a new
        // insight version changes it on deploy.
        source: "/.well-known/:card(mcp\\.json|mcp/server\\.json)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=300" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        // MCP Registry HTTP auth for is.envelop.unisafe/* (task_173): the public ed25519 key the
        // registry fetches at every publish. Extensionless, so name the type; no-cache so a rotated
        // key is seen at once (the publish job compares the live copy with the repository's).
        source: "/.well-known/mcp-registry-auth",
        headers: [
          { key: "Content-Type", value: "text/plain; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache" },
        ],
      },
      {
        source: "/.well-known/agent-skills/:file(.+\\.zip)",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        source: "/skills/:file*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=300" },
          // Same reasoning as the catalog: a published skill archive is public by definition, and without
          // this a browser-side `fetch()` of it fails for no reason anyone can see. At the edge a Cloudflare
          // Cache Rule ("agent-skill artifacts…") respects these headers for 2xx and never stores 4xx/5xx —
          // a deploy's restart window once got a traefik 404 cached here (task_131). The zone's 14400 is the
          // browser-TTL default, which that rule overrides.
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
    ];
  },
  // /create and /create/volatile were standalone pages until the wizard became the one create flow on
  // /app; the params open it with the product preselected. Temporary (307), not permanent: a 308 is
  // cached indefinitely and painful to undo, and the only thing it would buy is crawler equity these
  // routes never had — both were noindex and robots-disallowed. The audience is bookmarks and the
  // pinned agent-skill zips that shipped these paths. Next merges the incoming query into the
  // destination, so ?mode=advanced rides along.
  // OpenAI plugin directory domain proof (task_284): served from a route because the token is a runtime
  // secret (CI variable OPENAI_APPS_CHALLENGE), not a file in public/.
  async rewrites() {
    return [{ source: "/.well-known/openai-apps-challenge", destination: "/api/openai-apps-challenge" }];
  },
  async redirects() {
    return [
      { source: "/create", destination: "/app?create=stable", permanent: false },
      { source: "/create/volatile", destination: "/app?create=volatile", permanent: false },
    ];
  },
};

export default nextConfig;
