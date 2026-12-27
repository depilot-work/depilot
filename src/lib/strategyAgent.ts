// The command that hands a Think Tank strategy to the user's own depilot-operator agent (task_231; the
// agent side is the operator package 1.7+, task_230). The package is on npmjs as @depilot/operator, as the
// plugin's .mcp.json starts it, so the command needs no npm config on the user's machine (task_322).

export function agentCommand({ slug, manager, salts }: { slug: string; manager: string; salts: readonly string[] }): string {
  return [
    "npx -y @depilot/operator strategy add",
    `think-tank/${slug}`,
    `--manager ${manager}`,
    ...(salts.length ? [`--salts ${salts.join(",")}`] : []),
    "--mode propose",
  ].join(" ");
}
