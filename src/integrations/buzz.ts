import { existsSync } from "node:fs";
import { log } from "../config/index.ts";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const HEX64 = "[0-9a-f]{64}";

export type BuzzTurnContext = {
  channel: string;
  replyTo?: string;
  mentions: string[];
};

export type BuzzSendRequest = BuzzTurnContext & { content: string };

export function parseBuzzTurnContext(prompt: string): BuzzTurnContext | null {
  const channelLine = prompt.match(new RegExp(`Channel:\\s*([^\\n]+)`, "i"))?.[1] ?? "";
  const channel = channelLine.match(new RegExp(UUID, "i"))?.[0]?.toLowerCase();
  if (!channel) return null;

  const replyTo =
    prompt.match(new RegExp(`--reply-to\\s+(${HEX64})`, "i"))?.[1]?.toLowerCase() ??
    prompt.match(new RegExp(`(?:^|\\n)Event ID:\\s*(${HEX64})`, "i"))?.[1]?.toLowerCase();
  const mentions = [...prompt.matchAll(new RegExp(`hex:\\s*(${HEX64})`, "gi"))].map((match) =>
    match[1].toLowerCase(),
  );

  return { channel, replyTo, mentions: [...new Set(mentions)] };
}

export function resolveBuzzBin(): string | null {
  const onPath = Bun.which("buzz");
  if (onPath) return onPath;
  const bundled = "/Applications/Buzz.app/Contents/MacOS/buzz";
  return existsSync(bundled) ? bundled : null;
}

export function buildBuzzSendArgs(req: BuzzSendRequest): string[] {
  const args = ["messages", "send", "--channel", req.channel, "--content", "-"];
  if (req.replyTo) args.push("--reply-to", req.replyTo);
  for (const mention of req.mentions) {
    if (mention) args.push("--mention", mention);
  }
  return args;
}

export async function sendBuzzMessage(req: BuzzSendRequest): Promise<string> {
  const bin = resolveBuzzBin();
  if (!bin) throw new Error("buzz CLI not on PATH — cannot publish to the channel");
  if (!process.env.BUZZ_PRIVATE_KEY) {
    throw new Error("BUZZ_PRIVATE_KEY is unset on the host process — cannot sign a channel reply");
  }

  const proc = Bun.spawn([bin, ...buildBuzzSendArgs(req)], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  proc.stdin.write(req.content);
  proc.stdin.end();
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(stderr.trim() || stdout.trim() || `buzz messages send exited ${code}`);
  }
  log("published", req.channel, req.replyTo ?? "no-thread");
  return stdout.trim() || "sent";
}

export async function publishTurnReply(ctx: BuzzTurnContext | null, text: string): Promise<boolean> {
  const content = text.trim();
  if (!ctx || !content) return false;
  await sendBuzzMessage({ ...ctx, content });
  return true;
}
