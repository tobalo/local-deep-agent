import { describe, expect, test } from "bun:test";
import { loadSandboxPolicy } from "../src/runtime/microsandbox.ts";
import { skipHostPath } from "../src/runtime/workspace.ts";

describe("sandbox policy", () => {
  test("defaults to a restricted workspace without egress", () => {
    const policy = loadSandboxPolicy(`${import.meta.dir}/../sandbox.yaml`);
    expect(policy.image).toContain("alpine");
    expect(policy.allow).toEqual([]);
    expect(policy.workdir).toBe("/workspace");
    expect(policy.security).toBe("restricted");
  });

  test("excludes credentials and dependencies from copy mode", () => {
    for (const path of [
      ".env",
      "app/.env.local",
      "certs/key.pem",
      "certs/signing.key",
      ".ssh/id_ed25519",
      ".git/objects/01/secret",
      "node_modules/foo/index.js",
    ]) {
      expect(skipHostPath(path)).toBe(true);
    }
    expect(skipHostPath("src/index.ts")).toBe(false);
  });
});
