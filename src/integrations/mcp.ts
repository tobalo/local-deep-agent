import type { McpServer } from "@agentclientprotocol/sdk";
import { MultiServerMCPClient } from "@langchain/mcp-adapters";
import type { StructuredToolInterface } from "@langchain/core/tools";
import type { Config } from "../config/index.ts";
import { log } from "../config/index.ts";

export type McpHandle = { tools: StructuredToolInterface[]; close: () => Promise<void> };

const POSTHOG_FEATURES = [
  "customer_analytics",
  "dashboards",
  "data_schema",
  "events",
  "insights",
  "persons",
  "sql",
  "web_analytics",
];

const STRIPE_READ_ONLY_TOOLS = new Set([
  "explain_metric",
  "get_stripe_account_info",
  "list_metrics",
  "metric_drilldown",
  "search_stripe_documentation",
  "show_metric_app",
  "stripe_analytics",
  "stripe_api_details",
  "stripe_api_read",
  "stripe_api_search",
]);

export function buildPostHogMcpUrl(): string {
  const url = new URL("https://mcp.posthog.com/mcp");
  url.searchParams.set("features", POSTHOG_FEATURES.join(","));
  url.searchParams.set("mode", "cli");
  url.searchParams.set("readonly", "true");
  return url.toString();
}

export function filterStripeAnalyticsTools<T extends { name: string }>(tools: T[]): T[] {
  return tools.filter((tool) => {
    const name = tool.name.startsWith("stripe__") ? tool.name.slice("stripe__".length) : tool.name;
    return STRIPE_READ_ONLY_TOOLS.has(name);
  });
}

function remoteClient(name: string, url: string, headers: Record<string, string>) {
  return new MultiServerMCPClient({
    mcpServers: {
      [name]: {
        transport: "http",
        url,
        headers,
        automaticSSEFallback: false,
      },
    },
    prefixToolNameWithServerName: true,
    additionalToolNamePrefix: "",
    useStandardContentBlocks: true,
  });
}

export async function connectMcp(
  servers: McpServer[] | undefined,
  cfg: Config,
): Promise<McpHandle> {
  const closers: Array<() => Promise<void>> = [];
  const tools: StructuredToolInterface[] = [];

  if (cfg.analytics.posthog) {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cfg.analytics.posthog.personalApiKey}`,
      "x-posthog-mcp-mode": "cli",
      "x-posthog-read-only": "true",
    };
    if (cfg.analytics.posthog.projectId) {
      headers["x-posthog-project-id"] = cfg.analytics.posthog.projectId;
    }
    const client = remoteClient("posthog", buildPostHogMcpUrl(), headers);
    try {
      const loaded = await client.getTools();
      tools.push(...loaded);
      closers.push(() => client.close());
      log("PostHog MCP", `${loaded.length} read-only analytics tools`);
    } catch (error) {
      await client.close().catch(() => {});
      log("PostHog MCP failed (continuing):", error);
    }
  }

  if (cfg.analytics.stripe) {
    const client = remoteClient("stripe", "https://mcp.stripe.com", {
      Authorization: `Bearer ${cfg.analytics.stripe.restrictedApiKey}`,
    });
    try {
      const loaded = await client.getTools();
      const allowed = filterStripeAnalyticsTools(loaded);
      tools.push(...allowed);
      closers.push(() => client.close());
      log("Stripe MCP", `${allowed.length}/${loaded.length} read-only analytics tools allowed`);
    } catch (error) {
      await client.close().catch(() => {});
      log("Stripe MCP failed (continuing):", error);
    }
  }

  if (!cfg.allowHostMcp) {
    if (servers?.length) log("session MCP ignored; set ALLOW_HOST_MCP=1 only for a trusted ACP client");
  } else {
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
  }

  return {
    tools,
    close: async () => {
      await Promise.allSettled(closers.map((close) => close()));
    },
  };
}
