/**
 * A request the agent tools refuse because of what was asked, not because something broke: a bad
 * address, a chain without a deployment, a strategy not on the shelf. REST answers it with `status`;
 * MCP with an `isError` result carrying the message. Anything else is a 500 / a thrown tool error.
 */
export class AgentInputError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "AgentInputError";
  }
}
