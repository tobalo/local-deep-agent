import type { McpServer } from "@agentclientprotocol/sdk";
import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import type { StructuredToolInterface } from "@langchain/core/tools";
import { log } from "../config/index.ts";

export type McpHandle = { tools: StructuredToolInterface[]; close: () => Promise<void> };

export async function connectMcp(
  servers: McpServer[] | undefined,
  allowHostMcp: boolean,
): Promise<McpHandle> {
  if (!allowHostMcp) {
    if (servers?.length) log("session MCP ignored; set ALLOW_HOST_MCP=1 only for a trusted ACP client");
    return { tools: [], close: async () => {} };
  }

  const closers: Array<() => Promise<void>> = [];
  const tools: StructuredToolInterface[] = [];
  for (const server of servers ?? []) {
    if (!("command" in server) || !server.command) continue;
    const env = Object.fromEntries((server.env ?? []).map(({ name, value }) => [name, value]));
    try {
      const client = new MultiServerMCPClient({
        [server.name]: {
          transport: "stdio" as const,
          command: server.command,
          args: server.args ?? [],
          env,
        },
      });
      tools.push(...(await client.getTools()));
      closers.push(() => client.close());
    } catch (error) {
      log("MCP server failed (continuing):", server.name, error);
    }
  }

  return {
    tools,
    close: async () => {
      await Promise.allSettled(closers.map((close) => close()));
    },
  };
}
