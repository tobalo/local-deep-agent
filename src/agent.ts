import { ChatOllama } from "@langchain/ollama";
import { MemorySaver } from "@langchain/langgraph";
import type { StructuredToolInterface } from "@langchain/core/tools";
import {
  CompositeBackend,
  StateBackend,
  createDeepAgent,
  registerHarnessProfile,
  type DeepAgent,
} from "deepagents";
import type { Config } from "./config/index.ts";
import { log } from "./config/index.ts";
import { createOllamaToolContentMiddleware } from "./integrations/ollama.ts";
import { MicrosandboxBackend } from "./runtime/microsandbox.ts";
import { extraSystemPrompt, loadCustomTools } from "./tools/index.ts";
import { GUEST_WORKSPACE } from "./runtime/workspace.ts";

const SYSTEM = `You are a local Deep Agent in a Buzz/ACP session.
Project files live under /workspace in an isolated sandbox. Use filesystem tools and execute there (not host paths, not ".").
Your final text reply is posted to the Buzz channel automatically. Do not run \`buzz\` or \`messages send\` inside execute — the sandbox has no Buzz CLI and no signing key.
Sandbox network is deny-all. Prefer finishing the turn over endless planning.`;

const ANALYTICS_SYSTEM = `PostHog and Stripe tools are read-only analytics sources. Never attempt to create, update, delete, refund, or otherwise mutate provider data. State the date range, timezone, filters, and metric definition behind every result. Do not treat PostHog persons and Stripe customers as a deduplicated funnel unless the data contains an explicit shared identifier.`;

export type SessionRuntime = {
  agent: DeepAgent;
  sandbox: MicrosandboxBackend;
};

let profileReady = false;

export async function createSessionRuntime(
  cfg: Config,
  cwd: string,
  sessionId: string,
  tools: StructuredToolInterface[],
): Promise<SessionRuntime> {
  if (!profileReady) {
    registerHarnessProfile("ollama", {
      excludedTools: cfg.disableSubagents ? ["task"] : [],
      extraMiddleware: () => [createOllamaToolContentMiddleware()],
    });
    profileReady = true;
  }

  const model = new ChatOllama({
    model: cfg.model,
    baseUrl: cfg.ollamaHost,
    numCtx: cfg.numCtx,
    metadata: { ls_model_name: cfg.model, sessionId },
  });

  const sandbox = new MicrosandboxBackend(`lda-${sessionId}`, cfg);
  await sandbox.start(cwd);
  const backend = new CompositeBackend(new StateBackend(), { [`${GUEST_WORKSPACE}/`]: sandbox });
  const custom = loadCustomTools({ cfg, sessionId, cwd, sandbox });
  if (custom.length) log("custom tools", custom.map((t) => t.name).join(","));
  const system = cfg.analytics.posthog || cfg.analytics.stripe ? `${SYSTEM}\n${ANALYTICS_SYSTEM}` : SYSTEM;

  const agent = createDeepAgent({
    name: cfg.agentName,
    model,
    tools: [...custom, ...tools],
    systemPrompt: extraSystemPrompt ? `${system}\n${extraSystemPrompt}` : system,
    backend,
    memory: cfg.memory ? [cfg.memory] : undefined,
    skills: cfg.skills ? [cfg.skills] : undefined,
    checkpointer: new MemorySaver(),
  });

  return { agent, sandbox };
}
