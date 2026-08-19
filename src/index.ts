import { startAcp } from "./acp/server.ts";
import { checkEnvironment } from "./config/check.ts";
import { applyLangSmithEnv, loadConfig, log } from "./config/index.ts";
import { ensureMicrosandbox } from "./runtime/microsandbox.ts";

try {
  const cfg = loadConfig();
  applyLangSmithEnv(cfg);
  if (process.argv.includes("--check")) {
    await checkEnvironment(cfg);
  } else {
    await ensureMicrosandbox();
    await startAcp(cfg);
  }
} catch (error) {
  log(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
