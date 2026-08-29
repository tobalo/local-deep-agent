import { describe, expect, test } from "bun:test";
import { ToolMessage } from "@langchain/core/messages";
import { buildBuzzSendArgs, parseBuzzTurnContext } from "../src/integrations/buzz.ts";
import {
  normalizeOllamaToolMessages,
  stringifyToolContent,
} from "../src/integrations/ollama.ts";
import {
  buildPostHogMcpUrl,
  filterStripeAnalyticsTools,
} from "../src/integrations/mcp.ts";

describe("Buzz integration", () => {
  test("reads channel, reply target, and sender from buzz-acp context", () => {
    const prompt = `[Context]
Scope: dm
Channel: tobalo (#08cafa0c-d9a6-416a-8127-86a311e16a86)
IMPORTANT: For ordinary replies in this turn, use \`--reply-to abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789\` on \`buzz messages send\`

[Event]
Event ID: abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789
From: tobalo (npub: npub1qq, hex: 0d027422ed007b2e7ca476f2f2b346ff793302aafbcf1e55ff6e1cb0f3f4c99b)
Content: @local-deep-agent are you there?`;

    expect(parseBuzzTurnContext(prompt)).toEqual({
      channel: "08cafa0c-d9a6-416a-8127-86a311e16a86",
      replyTo: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
      mentions: ["0d027422ed007b2e7ca476f2f2b346ff793302aafbcf1e55ff6e1cb0f3f4c99b"],
    });
  });

  test("rejects prompts without a channel UUID", () => {
    expect(parseBuzzTurnContext("hello")).toBeNull();
  });

  test("passes reply content over stdin", () => {
    expect(
      buildBuzzSendArgs({
        channel: "08cafa0c-d9a6-416a-8127-86a311e16a86",
        content: "hello",
        mentions: [],
      }),
    ).toEqual(["messages", "send", "--channel", "08cafa0c-d9a6-416a-8127-86a311e16a86", "--content", "-"]);
  });
});

describe("Ollama integration", () => {
  test("converts Deep Agents text blocks to ChatOllama strings", () => {
    const source = new ToolMessage({
      content: [{ type: "text", text: "1  README.md" }],
      tool_call_id: "call-1",
      name: "read_file",
      status: "success",
      artifact: { retained: true },
    });

    const [normalized] = normalizeOllamaToolMessages([source]);

    expect(normalized).toBeInstanceOf(ToolMessage);
    expect(normalized.content).toBe("1  README.md");
    expect((normalized as ToolMessage).tool_call_id).toBe("call-1");
    expect((normalized as ToolMessage).artifact).toEqual({ retained: true });
  });

  test("serializes non-text tool blocks", () => {
    expect(stringifyToolContent([{ type: "image", mimeType: "image/png", data: "AA==" }] as never)).toBe(
      '{"type":"image","mimeType":"image/png","data":"AA=="}',
    );
  });
});

describe("analytics MCP integration", () => {
  test("forces PostHog analytics into read-only CLI mode", () => {
    const url = new URL(buildPostHogMcpUrl());

    expect(url.origin).toBe("https://mcp.posthog.com");
    expect(url.searchParams.get("readonly")).toBe("true");
    expect(url.searchParams.get("mode")).toBe("cli");
    expect(url.searchParams.get("features")?.split(",")).toContain("sql");
    expect(url.searchParams.get("features")?.split(",")).toContain("web_analytics");
  });

  test("allows only Stripe read and analytics tools", () => {
    const tools = [
      { name: "stripe__stripe_analytics" },
      { name: "stripe__stripe_api_read" },
      { name: "stripe__stripe_api_write" },
      { name: "stripe__create_refund" },
      { name: "stripe__stripe_report" },
    ];

    expect(filterStripeAnalyticsTools(tools).map(({ name }) => name)).toEqual([
      "stripe__stripe_analytics",
      "stripe__stripe_api_read",
    ]);
  });
});
