import {
  AgentSideConnection,
  PROTOCOL_VERSION,
  ndJsonStream,
  type Agent,
  type AuthenticateRequest,
  type CancelNotification,
  type InitializeRequest,
  type NewSessionRequest,
  type PromptRequest,
} from "@agentclientprotocol/sdk";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { awaitAllCallbacks } from "@langchain/core/callbacks/promises";
import type { DeepAgent } from "deepagents";
import { type Config, VERSION, debug, log } from "../config/index.ts";
import { createSessionRuntime } from "../agent.ts";
import { parseBuzzTurnContext, publishTurnReply } from "../integrations/buzz.ts";
import { connectMcp } from "../integrations/mcp.ts";
import type { MicrosandboxBackend } from "../runtime/microsandbox.ts";
import { GUEST_WORKSPACE, resolveSessionCwd } from "../runtime/workspace.ts";

type Session = {
  id: string;
  threadId: string;
  abort: AbortController;
  agent: DeepAgent;
  sandbox: MicrosandboxBackend;
  closeMcp: () => Promise<void>;
};

function stdinStream() {
  const input = new ReadableStream<Uint8Array>({
    start(controller) {
      process.stdin.on("data", (c) => {
        controller.enqueue(typeof c === "string" ? new TextEncoder().encode(c) : new Uint8Array(c));
      });
      process.stdin.on("end", () => controller.close());
      process.stdin.on("error", (e) => controller.error(e));
    },
  });
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      return new Promise((resolve, reject) => {
        process.stdout.write(chunk, (err) => (err ? reject(err) : resolve()));
      });
    },
  });
  return ndJsonStream(output, input);
}

function promptText(prompt: PromptRequest["prompt"]) {
  return prompt.filter((b) => b.type === "text").map((b) => b.text).join("\n");
}

function assistantText(msg: unknown): string {
  if (!AIMessage.isInstance(msg)) return "";
  if (typeof msg.content === "string") return msg.content;
  if (!Array.isArray(msg.content)) return "";
  return msg.content
    .map((block) => {
      const b = block as { type?: string; text?: string };
      return b.type === "text" && b.text ? b.text : "";
    })
    .filter(Boolean)
    .join("");
}

function collectMessages(event: unknown): unknown[] {
  if (!event || typeof event !== "object") return [];
  const rec = event as Record<string, unknown>;
  if (Array.isArray(rec.messages)) return rec.messages;
  for (const v of Object.values(rec)) {
    if (v && typeof v === "object" && Array.isArray((v as { messages?: unknown }).messages)) {
      return (v as { messages: unknown[] }).messages;
    }
  }
  return [];
}

export async function startAcp(cfg: Config) {
  const sessions = new Map<string, Session>();

  const destroy = async (s: Session) => {
    s.abort.abort();
    await s.closeMcp();
    await s.sandbox.destroy();
    sessions.delete(s.id);
  };

  const shutdown = async () => {
    await Promise.all([...sessions.values()].map(destroy));
    await awaitAllCallbacks();
  };
  process.on("SIGINT", () => void shutdown().then(() => process.exit(0)));
  process.on("SIGTERM", () => void shutdown().then(() => process.exit(0)));

  const conn = new AgentSideConnection((client): Agent => ({
    async initialize(_params: InitializeRequest) {
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: { name: cfg.agentName, version: VERSION },
        agentCapabilities: {
          loadSession: false,
          promptCapabilities: { image: true, audio: false, embeddedContext: true },
          mcpCapabilities: { http: false, sse: false },
        },
        authMethods: [],
      };
    },
    async authenticate(_params: AuthenticateRequest) {},
    async newSession(params: NewSessionRequest) {
      const hostCwd = resolveSessionCwd(params.cwd, cfg.workspaceRoot);
      const id = `sess_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const mcp = await connectMcp(params.mcpServers, cfg.allowHostMcp);
      let runtime;
      try {
        runtime = await createSessionRuntime(cfg, hostCwd, id, mcp.tools);
      } catch (err) {
        await mcp.close();
        throw err;
      }
      sessions.set(id, {
        id,
        threadId: crypto.randomUUID(),
        abort: new AbortController(),
        agent: runtime.agent,
        sandbox: runtime.sandbox,
        closeMcp: mcp.close,
      });
      log("session", id, "host", hostCwd, "guest", GUEST_WORKSPACE);
      return { sessionId: id };
    },
    async prompt(params: PromptRequest) {
      const s = sessions.get(params.sessionId);
      if (!s) throw new Error(`Session not found: ${params.sessionId}`);
      s.abort = new AbortController();
      const text = promptText(params.prompt);
      const turn = parseBuzzTurnContext(text);
      let lastReply = "";
      debug(cfg, "prompt", text.slice(0, 120));
      try {
        const stream = await s.agent.stream(
          { messages: [new HumanMessage(text)] },
          { configurable: { thread_id: s.threadId }, signal: s.abort.signal },
        );
        for await (const event of stream) {
          if (s.abort.signal.aborted) return { stopReason: "cancelled" as const };
          for (const msg of collectMessages(event)) {
            if (AIMessage.isInstance(msg)) {
              const visible = assistantText(msg);
              if (visible) lastReply = visible;
              if (typeof msg.content === "string" && msg.content) {
                await client.sessionUpdate({
                  sessionId: s.id,
                  update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: msg.content } },
                });
              } else if (Array.isArray(msg.content)) {
                for (const block of msg.content) {
                  const b = block as { type?: string; text?: string; thinking?: string };
                  if (b.type === "thinking" && b.thinking) {
                    await client.sessionUpdate({
                      sessionId: s.id,
                      update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: b.thinking } },
                    });
                  } else if (b.type === "text" && b.text) {
                    await client.sessionUpdate({
                      sessionId: s.id,
                      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: b.text } },
                    });
                  }
                }
              }
              for (const tc of msg.tool_calls ?? []) {
                await client.sessionUpdate({
                  sessionId: s.id,
                  update: {
                    sessionUpdate: "tool_call",
                    toolCallId: tc.id ?? crypto.randomUUID(),
                    title: tc.name,
                    kind: tc.name === "execute" ? "execute" : "other",
                    status: "in_progress",
                    rawInput: tc.args,
                  },
                });
              }
            } else if (ToolMessage.isInstance(msg)) {
              const body = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content);
              await client.sessionUpdate({
                sessionId: s.id,
                update: {
                  sessionUpdate: "tool_call_update",
                  toolCallId: msg.tool_call_id ?? "unknown",
                  status: "completed",
                  content: [{ type: "content", content: { type: "text", text: body } }],
                },
              });
            }
          }
          const todos = (event as { todos?: Array<{ content: string; status: string }> }).todos;
          if (Array.isArray(todos)) {
            await client.sessionUpdate({
              sessionId: s.id,
              update: {
                sessionUpdate: "plan",
                entries: todos.map((t) => ({
                  content: t.content,
                  priority: "medium" as const,
                  status: t.status === "completed" ? "completed" : t.status === "in_progress" ? "in_progress" : "pending",
                })),
              },
            });
          }
        }
        await publishTurnReply(turn, lastReply).catch((e) => log("publish failed", e));
        return { stopReason: "end_turn" as const };
      } catch (err) {
        if (s.abort.signal.aborted || (err as Error).name === "AbortError") {
          return { stopReason: "cancelled" as const };
        }
        log("prompt failed", err);
        const published = await publishTurnReply(turn, lastReply).catch((e) => {
          log("publish failed", e);
          return false;
        });
        if (published) return { stopReason: "end_turn" as const };
        throw err;
      }
    },
    async cancel(params: CancelNotification) {
      sessions.get(params.sessionId)?.abort.abort();
    },
  }), stdinStream());

  log("ACP listening on stdio");
  await conn.closed;
  await shutdown();
}
