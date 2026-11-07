// The command that hands a Think Tank strategy to the user's own envelop-mcp-lp agent (task_231; the
// agent side is mcp-lp 1.7, task_230). The registry flag is scoped to @envelop, exactly as the plugin's
// .mcp.json starts the server, so it works without any npm config on the user's machine.

export const MCP_LP_REGISTRY = "https://gitlab.com/api/v4/projects/83757781/packages/npm/";

export function agentCommand({ slug, manager, salts }: { slug: string; manager: string; salts: readonly string[] }): string {
  return [
    "npx -y",
    `--@envelop:registry=${MCP_LP_REGISTRY}`,
    "@envelop/mcp-lp strategy add",
    `think-tank/${slug}`,
    `--manager ${manager}`,
    ...(salts.length ? [`--salts ${salts.join(",")}`] : []),
    "--mode propose",
  ].join(" ");
}
