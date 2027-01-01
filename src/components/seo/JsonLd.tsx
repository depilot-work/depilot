import {
  AGENTS_URL,
  APP_DESCRIPTION,
  APP_NAME,
  OPERATOR_URL,
  MCP_DOCS_URL,
  MCP_HTTP_URL,
  MCP_REGISTRY_URL,
  PLUGIN_MARKETPLACE_URL,
  SITE_URL,
  SKILL_ZIP_URL,
} from "@config/app";
import { FAQ_ITEMS, type Faq } from "@/content/landing";

const CLAUDE_DIRECTORY_URL = "https://claude.ai/directory/connectors/unisafe";
const PAIDMCP_URL = "https://paidmcp.dev/mcp/depilot";
const MCP_SOURCE_URL = "https://github.com/dao-envelop/uniswap-v4-lp-mcp";
const REPO_URL = "https://gitlab.com/envelop/protocol-v2/stablelp-ui";

// Server-only structured-data helpers. Renders a JSON-LD <script>; builders produce schema.org
// objects reused across layout (Organization, WebSite) and the landing (SoftwareApplication, FAQPage).

export function JsonLd({ data }: { data: object }) {
  return (
    <script
      type="application/ld+json"
      // JSON.stringify output is safe to inline; "<" is the only XSS vector — escape it.
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }}
    />
  );
}

export function organizationSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    // Stable @ids so other graphs can point at these entities instead of describing them again.
    "@id": `${SITE_URL}#organization`,
    name: APP_NAME,
    alternateName: ["unisafe", "unisafe by Envelop"],
    url: SITE_URL,
    description: APP_DESCRIPTION,
    logo: `${SITE_URL}/icon.svg`,
    // Directory and source listings (task_303): the Claude connector, the PaidMCP card (task_335), the MCP repo
    // named in insight/server.json, this repo.
    sameAs: [OPERATOR_URL, CLAUDE_DIRECTORY_URL, PAIDMCP_URL, MCP_SOURCE_URL, REPO_URL],
  };
}

export function websiteSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${SITE_URL}#website`,
    name: APP_NAME,
    url: SITE_URL,
    description: APP_DESCRIPTION,
  };
}

export function softwareAppSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    "@id": `${SITE_URL}#app`,
    name: APP_NAME,
    applicationCategory: "FinanceApplication",
    operatingSystem: "Web",
    url: SITE_URL,
    description: APP_DESCRIPTION,
    softwareHelp: { "@type": "CreativeWork", url: AGENTS_URL },
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  };
}

export function faqSchema(items: Faq[] = FAQ_ITEMS) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };
}

/**
 * The agent page's graph: the hosted server, the local one and the skill, as three distinct things.
 *
 * `WebAPI` is a pending schema.org term — valid and validator-clean, but Google builds no rich result
 * from it. It is here for the parsers that do read JSON-LD looking for machine entry points, which is
 * the audience this page is written for in the first place. The `potentialAction` lives on the API,
 * not on the WebSite: only SearchAction is widely consumed there, and this site has no search.
 */
export function agentsGraphSchema() {
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${AGENTS_URL}#page`,
        url: AGENTS_URL,
        name: "Depilot for AI agents",
        isPartOf: { "@id": `${SITE_URL}#website` },
        about: { "@id": `${SITE_URL}#app` },
        mainEntity: { "@id": `${AGENTS_URL}#mcp-http` },
      },
      {
        "@type": "WebAPI",
        "@id": `${AGENTS_URL}#mcp-http`,
        name: "depilot — hosted MCP server",
        alternateName: "envelop-lp-insight",
        description:
          "Model Context Protocol server for Depilot Uniswap v4 LP managers: position history and realised fees, authorised operators, which of a manager's pools pays best, and whether moving a position is worth it. Streamable HTTP, no install; it holds no key and cannot sign a transaction. Reads are free and need no API key; creating a manager, the Watcher and the cloud Executor are paid in USDC over x402.",
        url: MCP_HTTP_URL,
        documentation: MCP_DOCS_URL,
        sameAs: [MCP_REGISTRY_URL],
        provider: { "@id": `${SITE_URL}#organization` },
        potentialAction: {
          "@type": "Action",
          name: "Call an MCP tool (JSON-RPC 2.0 over Streamable HTTP)",
          target: {
            "@type": "EntryPoint",
            urlTemplate: MCP_HTTP_URL,
            httpMethod: "POST",
            contentType: "application/json",
            encodingType: "application/json",
          },
        },
      },
      {
        "@type": "SoftwareApplication",
        "@id": `${AGENTS_URL}#mcp-local`,
        name: "@depilot/operator",
        alternateName: ["depilot-operator", "@envelop/mcp-lp", "envelop-mcp-lp"],
        applicationCategory: "DeveloperApplication",
        operatingSystem: "Node.js 20+ (macOS, Linux, Windows)",
        description:
          "Local MCP server that holds a dedicated operator key and signs: allocate, recenter, move liquidity between the manager's pools, claim and reinvest. It can never withdraw, change the price oracle or authorise another operator.",
        installUrl: PLUGIN_MARKETPLACE_URL,
        softwareHelp: { "@type": "CreativeWork", url: MCP_DOCS_URL },
        provider: { "@id": `${SITE_URL}#organization` },
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      },
      {
        "@type": "CreativeWork",
        "@id": `${AGENTS_URL}#skill`,
        name: "depilot agent skill",
        alternateName: "envelop-mcp-lp",
        description:
          "Documentation an agent loads: what a Manager NFT is, how Stable differs from Volatile, what the fees are, and which steps only the NFT holder can do in the browser. It connects nothing and cannot move funds.",
        url: SKILL_ZIP_URL,
        encodingFormat: "application/zip",
        about: { "@id": `${SITE_URL}#app` },
      },
    ],
  };
}
