import { readFileSync } from "node:fs";
import { dirname } from "node:path";
import { install, isInstalled, NetworkPolicy, Sandbox } from "microsandbox";
import {
  BaseSandbox,
  type ExecuteResponse,
  type FileDownloadResponse,
  type FileUploadResponse,
} from "deepagents";
import type { Config } from "../config/index.ts";
import { log } from "../config/index.ts";
import { GUEST_WORKSPACE, hostProjectFiles } from "./workspace.ts";

export type SandboxPolicy = {
  image: string;
  cpus: number;
  memoryMib: number;
  workdir: string;
  security: "default" | "restricted";
  allow: Array<{ target: "host" | "domain"; value?: string; port: number }>;
};

function memoryMib(raw: unknown): number {
  const value = String(raw ?? "1G").trim().toLowerCase();
  const amount = Number.parseFloat(value);
  if (value.endsWith("g")) return Math.round(amount * 1024);
  if (value.endsWith("m")) return Math.round(amount);
  return Number.isFinite(amount) ? Math.round(amount) : 1024;
}

function parseAllow(raw: unknown): SandboxPolicy["allow"] {
  if (!raw || typeof raw !== "object") return [];
  const list = (raw as { allow?: unknown }).allow;
  if (!Array.isArray(list)) return [];

  const allow: SandboxPolicy["allow"] = [];
  for (const item of list) {
    const match = String(item).match(/^(host|[^:]+):tcp:(\d+)$/);
    if (!match) continue;
    allow.push(
      match[1] === "host"
        ? { target: "host", port: Number(match[2]) }
        : { target: "domain", value: match[1], port: Number(match[2]) },
    );
  }
  return allow;
}

export function loadSandboxPolicy(path: string): SandboxPolicy {
  const raw = Bun.YAML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  return {
    image: String(raw.image ?? "alpine:3.21"),
    cpus: Number(raw.cpus ?? 1),
    memoryMib: memoryMib(raw.memory),
    workdir: String(raw.workdir ?? GUEST_WORKSPACE),
    security: raw.security === "default" ? "default" : "restricted",
    allow: parseAllow(raw.network),
  };
}

export async function ensureMicrosandbox() {
  if (!isInstalled()) {
    log("microsandbox runtime missing — installing");
    await install();
  }
  log("microsandbox runtime ready");
}

export class MicrosandboxBackend extends BaseSandbox {
  readonly id: string;
  private vm: Sandbox | undefined;

  constructor(
    id: string,
    private readonly cfg: Config,
  ) {
    super();
    this.id = id;
  }

  async start(cwd: string) {
    const policy = loadSandboxPolicy(this.cfg.sandbox.conf);
    let builder = Sandbox.builder(this.id)
      .image(policy.image)
      .cpus(policy.cpus)
      .memory(policy.memoryMib)
      .workdir(policy.workdir)
      .security(policy.security)
      .replace()
      .ephemeral(true)
      .quietLogs()
      .patch((patch) => patch.mkdir(policy.workdir, { mode: 0o755 }));

    builder = builder.network((network) => {
      const rules = NetworkPolicy.builder().defaultDeny();
      for (const allowed of policy.allow) {
        rules.rule((rule) => {
          rule.egress().tcp().port(allowed.port);
          if (allowed.target === "host") rule.allowHost();
          else if (allowed.value) rule.allowDomain(allowed.value);
          return rule;
        });
      }
      return network.policy(rules.build());
    });

    if (this.cfg.sandbox.workspace === "bind") {
      builder = builder.volume(policy.workdir, (mount) => mount.bind(cwd));
    }
    this.vm = await builder.create();
    if (this.cfg.sandbox.workspace === "copy") {
      await this.uploadFiles(await hostProjectFiles(cwd));
    }
    log("sandbox up", this.id, policy.workdir);
  }

  async destroy() {
    try {
      await this.vm?.stop();
    } catch (error) {
      log("sandbox stop failed", this.id, error);
    }
    this.vm = undefined;
  }

  async execute(command: string): Promise<ExecuteResponse> {
    if (!this.vm) throw new Error("sandbox not started");
    const result = await this.vm.execWith("sh", (exec) =>
      exec.args(["-c", command]).cwd(GUEST_WORKSPACE).timeout(this.cfg.sandbox.timeout * 1000),
    );
    return {
      output: `${result.stdout()}${result.stderr()}`,
      exitCode: result.code,
      truncated: false,
    };
  }

  async uploadFiles(files: Array<[string, Uint8Array]>): Promise<FileUploadResponse[]> {
    if (!this.vm) throw new Error("sandbox not started");
    const fs = this.vm.fs();
    const results: FileUploadResponse[] = [];
    for (const [path, bytes] of files) {
      try {
        await this.vm.execWith("mkdir", (exec) => exec.args(["-p", dirname(path)]));
        await fs.write(path, bytes);
        results.push({ path, error: null });
      } catch {
        results.push({ path, error: "invalid_path" });
      }
    }
    return results;
  }

  async downloadFiles(paths: string[]): Promise<FileDownloadResponse[]> {
    if (!this.vm) throw new Error("sandbox not started");
    const fs = this.vm.fs();
    const results: FileDownloadResponse[] = [];
    for (const path of paths) {
      try {
        results.push({ path, content: await fs.read(path), error: null });
      } catch {
        results.push({ path, content: null, error: "file_not_found" });
      }
    }
    return results;
  }
}
