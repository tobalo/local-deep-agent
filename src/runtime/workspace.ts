import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export const GUEST_WORKSPACE = "/workspace";

export function skipHostPath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/");
  const parts = normalized.split("/");
  const base = parts.at(-1) ?? normalized;
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (parts.includes(".git") || parts.includes("node_modules") || parts.includes("secrets")) return true;
  if (/^id_(rsa|dsa|ecdsa|ed25519)$/.test(base)) return true;
  return /\.(key|pem|p12|pfx)$/.test(base);
}

export function resolveSessionCwd(cwd: string | undefined, fallback: string): string {
  return cwd?.startsWith("/") ? cwd : fallback;
}

export async function hostProjectFiles(cwd: string): Promise<Array<[string, Uint8Array]>> {
  const root = resolve(cwd);
  const files: Array<[string, Uint8Array]> = [];
  const glob = new Bun.Glob("**/*");
  for await (const relativePath of glob.scan({ cwd: root, onlyFiles: true, dot: true })) {
    if (skipHostPath(relativePath)) continue;
    const source = join(root, relativePath);
    files.push([join(GUEST_WORKSPACE, relativePath), new Uint8Array(await readFile(source))]);
  }
  return files;
}
