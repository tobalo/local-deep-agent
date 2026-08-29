# local-deep-agent

A local [Deep Agents](https://docs.langchain.com/oss/javascript/deepagents/overview) process that Buzz Desktop (or [buzz-acp](https://github.com/block/buzz/tree/main/crates/buzz-acp)) can spawn over ACP. Inference is [Ollama](https://ollama.com) on the host. File and shell work run in a [microsandbox](https://docs.microsandbox.dev/sdk/setup) microVM (`sandbox.yaml`, guest `/workspace`). Channel replies are published on the **host** with `buzz messages send`.

> **⚠️ Warning:** This software is under active development. While functional, it may contain bugs and undergo breaking changes. Use caution with production deployments and ensure you have proper backups.

## Requirements

| | |
| --- | --- |
| OS | macOS (Apple Silicon). microsandbox uses libkrun. |
| [Bun](https://bun.sh) | ≥ 1.2 (`curl -fsSL https://bun.sh/install \| bash`) |
| [Ollama](https://ollama.com) | running locally, model pulled |
| [Buzz Desktop](https://buzz.xyz) | or `buzz-acp` + `buzz` on `PATH` |
| microsandbox | `bun run check` installs the runtime if missing |

Default model: `qwen3.8:27b-mlx` (~18 GB). Alternate: `muse-glimmer:30b-mlx`.

## Quick start (Buzz Desktop)

From a clone of this repo:

```bash
cd local-deep-agent
cp .env.example .env          # optional: add LANGSMITH_API_KEY
ollama pull qwen3.8:27b-mlx   # skip if you already have it
bun install
bun run check                 # Bun + Ollama + model + microsandbox + buzz CLI
bun run desktop               # prints 3 absolute values — copy them
```

`bun run check` must print `buzz` with a path (Desktop’s binary or `~/.local/bin/buzz`). If it warns that the CLI is missing, install or open Buzz Desktop and re-run check before continuing.

### 1. Register the custom harness

Desktop does not start in this repo, so Command and both argument paths must be **absolute**. `bun run desktop` prints three lines. Open **Settings → Runtimes → Custom harness** and paste **exactly**:

| Box | Paste |
| --- | --- |
| **Name** | `Local Deep Agent` |
| **Command** | line 1 (`…/bin/bun`) |
| **Arguments → first box** | line 2 (`--env-file=/abs/path/to/clone/.env`) |
| **Arguments → second box** | line 3 (`/abs/path/to/clone/src/index.ts`) |

Leave **Env vars** empty. Do not put `BUZZ_PRIVATE_KEY` or `BUZZ_RELAY_URL` here — buzz-acp injects them. **Save**.

`--env-file=…` is one argument so it fits the two-box form. Always re-run `bun run desktop` after moving the clone.

### 2. Create the agent

1. **Create Agent** → harness **Local Deep Agent**. Or whatever name you like.
2. **Use harness defaults**.
3. Do **not** open **Customize** and do **not** pick a model.

This agent does not advertise ACP models, so **Customize → Model** will say it “reported no models.” The model is `OLLAMA_MODEL` in `.env`.

### 3. Talk to it

Start the agent, @mention it in a channel or DM you own (`respond_to` defaults to owner-only). Restart the runtime after pulling code so it reloads `src/index.ts`.

**It worked** when the thread has a real reply and the agent log contains `[lda] published …`. Activity-pane text alone is not a send.

Logs: `~/Library/Application Support/xyz.block.buzz.app/agents/logs/` (search for `local-deep-agent` / `[lda]`).

## How replies work

buzz-acp streams `agent_message_chunk` into the activity UI. That is **not** a channel message.

This process posts the final reply itself, on the host, using the `buzz` CLI and the `BUZZ_PRIVATE_KEY` / `BUZZ_RELAY_URL` that buzz-acp already injects. Custom harnesses in Buzz Desktop ship with `mcp_cmd=` empty — that is expected. You do **not** need a publisher MCP, and you do **not** need extra ports in `sandbox.yaml`. The guest has no Buzz CLI and no signing key.

A working turn logs:

```text
[lda] published <channel-uuid> <event-id-or-no-thread>
```

If that line is missing, nothing landed in the thread.

## Runtime and data flow

```mermaid
sequenceDiagram
    actor User as Buzz user
    participant Relay as Buzz relay
    participant ACP as buzz-acp (host)
    participant LDA as local-deep-agent (host)
    participant Agent as Deep Agents (host)
    participant VM as microsandbox VM
    participant Ollama as Ollama (host)
    participant Buzz as buzz CLI (host)

    User->>Relay: Mention the agent
    Relay->>ACP: Channel event
    ACP->>LDA: session/new(cwd, mcpServers)
    LDA->>VM: Start ephemeral VM and seed /workspace
    ACP->>LDA: session/prompt(context + message)
    LDA->>Agent: Invoke with HumanMessage
    loop Model and tool loop
        Agent->>Ollama: Local inference
        Ollama-->>Agent: Text, reasoning, or tool calls
        opt Filesystem or execute tool
            Agent->>VM: Run against /workspace
            VM-->>Agent: Tool result
        end
        Agent-->>LDA: Stream events
        LDA-->>ACP: session/update
    end
    LDA->>Buzz: messages send (argv + content on stdin)
    Buzz->>Relay: Signed channel reply
    Relay-->>User: Thread reply
```

Deep Agents, Ollama calls, ACP stdio, and Buzz publishing run on the trusted host. The microVM is a backend for built-in filesystem and `execute` tools; it does not contain the agent process, Ollama, the Buzz CLI, or host credentials.

### Security boundaries

- Each ACP session gets an ephemeral, restricted microVM. Default `copy` mode seeds `/workspace` while excluding `.env*`, keys, `node_modules`, and Git metadata.
- Guest networking is deny-all. Host Ollama inference and host Buzz publishing do not require guest egress.
- The final reply target comes from the incoming Buzz context. Content is sent to the host `buzz` CLI over stdin with an argument array, without a model-controlled host shell command.
- `BUZZ_PRIVATE_KEY` and optional LangSmith credentials stay in the host environment. LangSmith tracing sends turn data to LangSmith when enabled; inference remains local.
- Client-provided stdio MCP servers are host processes and are disabled by default. Set `ALLOW_HOST_MCP=1` only when the ACP client and every supplied MCP command are trusted.
- `SANDBOX_WORKSPACE=bind` mounts the host workspace read/write and intentionally weakens file isolation. Custom tools in `src/tools/` also run as trusted host code.

## Troubleshooting

| Symptom | Cause | What to do |
| --- | --- | --- |
| Activity shows a reply, thread does not | ACP chunks are not channel messages | Confirm `[lda] published …`. Restart the agent after a pull. |
| `mcp_cmd=` empty in the harness log | Desktop custom harness does not inject a publisher MCP | Expected. This process publishes on the host. |
| `[lda] published` never appears | No host `buzz` CLI, or no `BUZZ_PRIVATE_KEY` on the process | `bun run check` must print a `buzz` path. Do not override Buzz env in the harness. |
| `Turn error` / “Codex model isn’t supported” | Generic Desktop wrapper for ACP `-32603` (`session/prompt` threw) | Search the same log for `[lda] prompt failed`. Not a Codex/model-picker issue. |
| `DM context fetch timed out` | buzz-acp timed out talking to the **relay** | Not `sandbox.yaml`. Retry; check relay connectivity. |
| `No files found in .` | Deep Agents `.` is not `/workspace` | Use `/workspace`. Host cwd is only the seed. |
| Tempted to add network access to `sandbox.yaml` | Guest network is not the inference or publish path | Leave the guest network deny-all. Ollama and Buzz run on the host. |

## Config

Copy `.env.example` → `.env`. Values are loaded because the Desktop spawn includes `--env-file=…`. Do not commit `.env`.

| Variable | Default | Notes |
| --- | --- | --- |
| `OLLAMA_HOST` | `http://127.0.0.1:11434` | Host Ollama |
| `OLLAMA_MODEL` | `qwen3.8:27b-mlx` | Also `muse-glimmer:30b-mlx` |
| `AGENT_NAME` | `local-deep-agent` | ACP `agentInfo.name` |
| `LANGSMITH_API_KEY` | unset | Optional. Tracing is on when a key is present |
| `LANGSMITH_PROJECT` | `local-deep-agent` | |
| `LANGSMITH_TRACING` | on if key set | Set `false` to force off |
| `POSTHOG_PERSONAL_API_KEY` | unset | Optional read-only PostHog analytics MCP; must start with `phx_` |
| `POSTHOG_PROJECT_ID` | unset | Pins the PostHog MCP session to one project |
| `STRIPE_RESTRICTED_API_KEY` | unset | Optional read-only Stripe analytics MCP; `sk_` keys are rejected |
| `SANDBOX_WORKSPACE` | `copy` | `copy` = isolated seed of session cwd; `bind` = mount host cwd |
| `SANDBOX_EXECUTE_TIMEOUT` | `120` | Seconds per `execute` |
| `DISABLE_SUBAGENTS` | unset | `1` removes the `task` tool |
| `ALLOW_HOST_MCP` | unset | `1` enables trusted stdio MCP commands supplied by the ACP client |
| `DEBUG` | unset | Extra stderr |
| `NUM_CTX` | model default | Optional Ollama context |
| `SKILLS_PATH` / `MEMORY_PATH` | unset | Optional Deep Agents skills / `AGENTS.md` |

**Leave unset in `.env` when using Desktop:** `BUZZ_PRIVATE_KEY`, `BUZZ_RELAY_URL`, `BUZZ_AUTH_TAG`. buzz-acp provides them. Setting `BUZZ_RELAY_URL=ws://127.0.0.1:3000` is only for a local relay.

### Read-only GTM analytics

The agent connects directly to the official hosted [PostHog MCP](https://posthog.com/docs/model-context-protocol) and [Stripe MCP](https://docs.stripe.com/mcp) when their credentials are present. These are explicit host integrations and do not require `ALLOW_HOST_MCP`.

1. Create a PostHog personal API key with the **MCP Server** preset, set `POSTHOG_PERSONAL_API_KEY`, and set `POSTHOG_PROJECT_ID` to keep the session pinned to one project. The connection uses PostHog's read-only mode and exposes only analytics-related feature groups through its token-efficient CLI tool.
2. Create a [Stripe restricted key](https://docs.stripe.com/keys/restricted-api-keys) and set `STRIPE_RESTRICTED_API_KEY`. Give only the resources you need **Read** access and leave every write permission disabled. The runtime rejects unrestricted `sk_` keys and locally exposes only Stripe's account, analytics, metric, API-read, and documentation tools.

The Stripe analytics tools are currently private preview and may not appear for every account. `stripe_api_write`, refunds, report creation, and any unrecognized Stripe tools are always removed from the agent's tool list. Provider credentials stay in the host process and are never copied into the microsandbox.

After adding either credential, run `bun run check`. The preflight performs a real MCP handshake and fails if the configured provider does not return an allowed analytics tool.

## Isolation

`sandbox.yaml` is the guest policy (Alpine, restricted, `/workspace`). Guest network is deny-all. Ollama inference and Buzz publishing run in the host process, so neither requires guest egress.

| Runs on the host | Runs in the microVM |
| --- | --- |
| Deep Agents, Ollama, ACP stdio, read-only analytics MCPs, optional client MCP, `buzz messages send`, LangSmith | `ls` / `read_file` / `write_file` / `execute` against `/workspace` |

Do not put `.env`, Nostr keys, or `LANGSMITH_API_KEY` in the guest. `copy` mode skips `.env*`, keys, `node_modules`, and `.git` when seeding.

## Source layout

| Path | Responsibility |
| --- | --- |
| `src/index.ts` | Process entry point |
| `src/acp/` | ACP transport and session lifecycle |
| `src/config/` | Environment configuration and preflight checks |
| `src/integrations/` | Trusted host adapters for Buzz, MCP, and Ollama |
| `src/runtime/` | microsandbox lifecycle, policy, and workspace seeding |
| `src/tools/` | Optional trusted host-tool registry |
| `tests/` | Focused integration-boundary and isolation regressions |

## Other clients

**buzz-acp CLI** (this agent posts Buzz replies itself):

```bash
export BUZZ_ACP_AGENT_COMMAND="bun"
export BUZZ_ACP_AGENT_ARGS="--env-file=$PWD/.env $PWD/src/index.ts"
export BUZZ_ACP_IDLE_TIMEOUT="1800"
# BUZZ_PRIVATE_KEY + BUZZ_RELAY_URL must already be in the environment
buzz-acp
```

`buzz` must be on `PATH`. Idle timeout is silence on agent stdout; local 27B/30B thinking needs a high value.

**Zed / other ACP:** command `bun`, args `--env-file=/abs/.env` and `/abs/src/index.ts` (or run from the clone so Bun loads `.env`).

Stdio smoke test (no Buzz): `bun src/index.ts` — logs stay on stderr; stdout is ACP JSON-RPC only.

## Develop

```bash
bun test
bun run typecheck
bun run check
```

### Custom tools

Deep Agents already ships filesystem, `execute`, todos, and (unless `DISABLE_SUBAGENTS`) `task`. Add trusted host tools under `src/tools/` and register them in `src/tools/index.ts`:

```ts
// src/tools/search.ts
import { tool } from "@langchain/core/tools";

export const search = tool(
  async ({ query }: { query: string }) => {
    return `results for ${query}`;
  },
  {
    name: "search",
    description: "Search an internal index.",
    schema: {
      type: "object",
      properties: { query: { type: "string", description: "What to find" } },
      required: ["query"],
    },
  },
);
```

```ts
// src/tools/index.ts
import { search } from "./search.ts";

export const extraSystemPrompt = "Prefer the search tool for internal lookups.";

export function loadCustomTools(_ctx: ToolContext) {
  return [search];
}
```

ACP server: `src/acp/server.ts`. Host publish: `src/integrations/buzz.ts`. Isolation policy: `sandbox.yaml`.

ACP clients may also supply stdio MCP servers in `session/new`. They are ignored unless `ALLOW_HOST_MCP=1`; when enabled, their commands and tools run on the host, outside microsandbox. This opt-in does not control the explicitly configured PostHog and Stripe analytics connections above.

Ollama note: `deepagents` may return tool results as content-block arrays; `@langchain/ollama` only accepts string `ToolMessage.content`. The harness flattens those blocks before each model call (`src/integrations/ollama.ts`).

## License

[MIT](./LICENSE)
