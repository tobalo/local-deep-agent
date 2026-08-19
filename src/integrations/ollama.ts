import { type BaseMessage, ToolMessage } from "@langchain/core/messages";
import { createMiddleware } from "langchain";

/** ChatOllama requires string tool content; Deep Agents can return content blocks. */
export function stringifyToolContent(content: ToolMessage["content"]): string {
  if (typeof content === "string") return content;
  return content
    .map((block) => {
      if (
        typeof block === "object" &&
        block !== null &&
        "type" in block &&
        block.type === "text" &&
        "text" in block &&
        typeof block.text === "string"
      ) {
        return block.text;
      }
      return JSON.stringify(block) ?? String(block);
    })
    .join("\n");
}

export function normalizeOllamaToolMessages(messages: BaseMessage[]): BaseMessage[] {
  return messages.map((message) => {
    if (!ToolMessage.isInstance(message) || typeof message.content === "string") return message;
    return new ToolMessage({
      content: stringifyToolContent(message.content),
      tool_call_id: message.tool_call_id,
      name: message.name,
      id: message.id,
      status: message.status,
      artifact: message.artifact,
      metadata: message.metadata,
      additional_kwargs: message.additional_kwargs,
      response_metadata: message.response_metadata,
    });
  });
}

export function createOllamaToolContentMiddleware() {
  return createMiddleware({
    name: "OllamaToolContentMiddleware",
    wrapModelCall: (request, handler) =>
      handler({ ...request, messages: normalizeOllamaToolMessages(request.messages) }),
  });
}
