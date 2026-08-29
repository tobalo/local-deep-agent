import { resolve } from "node:path";

export const VERSION = "0.1.0";

const flag = (value: string | undefined) => value === "1" || value === "true";

export type Config = {
  agentName: string;
  model: string;
  ollamaHost: string;
  workspaceRoot: string;
  skills?: string;
  memory?: string;
  debug: boolean;
  numCtx?: number;
  disableSubagents: boolean;
  allowHostMcp: boolean;
  analytics: {
    posthog?: {
      personalApiKey: string;
      projectId?: string;
    };
    stripe?: {
      restrictedApiKey: string;
    };
  };
  sandbox: {
    conf: string;
    workspace: "copy" | "bind";
    timeout: number;
  };
  langsmith: {
    tracing: boolean;
    apiKey: string;
    project: string;
    endpoint: string;
  };
};

export function loadConfig(): Config {
  const apiKey = process.env.LANGSMITH_API_KEY?.trim() ?? "";
  const posthogApiKey = process.env.POSTHOG_PERSONAL_API_KEY?.trim() ?? "";
  const stripeApiKey = process.env.STRIPE_RESTRICTED_API_KEY?.trim() ?? "";
  const tracingEnv = process.env.LANGSMITH_TRACING;
  const tracing = tracingEnv === "true" || (tracingEnv !== "false" && apiKey.length > 0);
  const numCtx = process.env.NUM_CTX ? Number(process.env.NUM_CTX) : undefined;

  if (posthogApiKey && !posthogApiKey.startsWith("phx_")) {
    throw new Error("POSTHOG_PERSONAL_API_KEY must be a PostHog personal API key (phx_...).");
  }
  if (stripeApiKey && !/^rk_(test|live)_/.test(stripeApiKey)) {
    throw new Error(
      "STRIPE_RESTRICTED_API_KEY must be a restricted key (rk_test_... or rk_live_...); unrestricted sk_ keys are rejected.",
    );
  }

  return {
    agentName: process.env.AGENT_NAME || "local-deep-agent",
    model: process.env.OLLAMA_MODEL || "qwen3.8:27b-mlx",
    ollamaHost: process.env.OLLAMA_HOST || "http://127.0.0.1:11434",
    workspaceRoot: process.env.WORKSPACE_ROOT || process.cwd(),
    skills: process.env.SKILLS_PATH || undefined,
    memory: process.env.MEMORY_PATH || undefined,
    debug: flag(process.env.DEBUG),
    numCtx: Number.isFinite(numCtx) ? numCtx : undefined,
    disableSubagents: flag(process.env.DISABLE_SUBAGENTS),
    allowHostMcp: flag(process.env.ALLOW_HOST_MCP),
    analytics: {
      posthog: posthogApiKey
        ? {
            personalApiKey: posthogApiKey,
            projectId: process.env.POSTHOG_PROJECT_ID?.trim() || undefined,
          }
        : undefined,
      stripe: stripeApiKey ? { restrictedApiKey: stripeApiKey } : undefined,
    },
    sandbox: {
      conf: process.env.SANDBOX_CONF || resolve(import.meta.dir, "../../sandbox.yaml"),
      workspace: process.env.SANDBOX_WORKSPACE === "bind" ? "bind" : "copy",
      timeout: Number(process.env.SANDBOX_EXECUTE_TIMEOUT || 120),
    },
    langsmith: {
      tracing,
      apiKey,
      project: process.env.LANGSMITH_PROJECT || "local-deep-agent",
      endpoint: (process.env.LANGSMITH_ENDPOINT || "https://api.smith.langchain.com").replace(/\/$/, ""),
    },
  };
}

export function applyLangSmithEnv(cfg: Config) {
  process.env.LANGSMITH_PROJECT ??= cfg.langsmith.project;
  process.env.LANGCHAIN_CALLBACKS_BACKGROUND ??= "true";
  if (!cfg.langsmith.tracing) return;
  if (!cfg.langsmith.apiKey) {
    throw new Error("LANGSMITH_TRACING=true but LANGSMITH_API_KEY is unset. Copy .env.example → .env.");
  }
  process.env.LANGSMITH_TRACING = "true";
}

export const log = (...args: unknown[]) => console.error("[lda]", ...args);

export function debug(cfg: Config, ...args: unknown[]) {
  if (cfg.debug) log(...args);
}
