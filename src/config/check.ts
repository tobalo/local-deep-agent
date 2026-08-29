import type { Config } from "./index.ts";
import { log } from "./index.ts";
import { resolveBuzzBin } from "../integrations/buzz.ts";
import { connectMcp } from "../integrations/mcp.ts";
import { ensureMicrosandbox, loadSandboxPolicy } from "../runtime/microsandbox.ts";

export async function checkEnvironment(cfg: Config) {
  const [major, minor] = Bun.version.split(".").map(Number);
  if (major < 1 || (major === 1 && minor < 2)) {
    throw new Error(`Bun >= 1.2 required, found ${Bun.version}`);
  }
  log("bun", Bun.version);

  const tags = await fetch(`${cfg.ollamaHost}/api/tags`).then((response) => {
    if (!response.ok) throw new Error(`Ollama unreachable at ${cfg.ollamaHost}`);
    return response.json() as Promise<{ models?: Array<{ name: string }> }>;
  });
  const models = (tags.models ?? []).map(({ name }) => name);
  if (!models.some((name) => name === cfg.model || name.startsWith(`${cfg.model}:`))) {
    throw new Error(`Model ${cfg.model} not found. Run: ollama pull ${cfg.model}`);
  }
  log("ollama", cfg.model);

  await ensureMicrosandbox();
  const policy = loadSandboxPolicy(cfg.sandbox.conf);
  const egress = policy.allow.map((rule) => `${rule.target}:${rule.port}`).join(",") || "none";
  log("sandbox", policy.image, "egress", egress);

  const buzz = resolveBuzzBin();
  if (buzz) log("buzz", buzz);
  else log("warn: buzz CLI not found — install Buzz Desktop or put `buzz` on PATH");

  if (cfg.langsmith.tracing) {
    const response = await fetch(`${cfg.langsmith.endpoint}/info`, {
      headers: { "x-api-key": cfg.langsmith.apiKey },
    });
    if (!response.ok) {
      throw new Error(`LangSmith unreachable (${response.status}). Check LANGSMITH_API_KEY / LANGSMITH_ENDPOINT.`);
    }
    log("langsmith", cfg.langsmith.project, `${cfg.langsmith.apiKey.slice(0, 8)}…`);
  }

  if (cfg.analytics.posthog || cfg.analytics.stripe) {
    const mcp = await connectMcp(undefined, cfg);
    try {
      if (cfg.analytics.posthog && !mcp.tools.some(({ name }) => name.startsWith("posthog__"))) {
        throw new Error("PostHog MCP is configured but no read-only analytics tools were loaded.");
      }
      if (cfg.analytics.stripe && !mcp.tools.some(({ name }) => name.startsWith("stripe__"))) {
        throw new Error("Stripe MCP is configured but no allowlisted read-only analytics tools were loaded.");
      }
    } finally {
      await mcp.close();
    }
  }

  log("buzz-acp spawn:", `bun ${import.meta.dir}/../index.ts`);
}
