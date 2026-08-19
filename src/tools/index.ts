import type { StructuredToolInterface } from "@langchain/core/tools";
import type { Config } from "../config/index.ts";
import type { MicrosandboxBackend } from "../runtime/microsandbox.ts";

export type ToolContext = {
  cfg: Config;
  sessionId: string;
  cwd: string;
  sandbox: MicrosandboxBackend;
};

export const extraSystemPrompt = "";

export function loadCustomTools(_ctx: ToolContext): StructuredToolInterface[] {
  return [];
}
