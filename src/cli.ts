import { runQrLogin } from "./auth/login.js";
import { loadConfig } from "./config.js";
import { IlinkClient } from "./ilink/client.js";
import { createLogger } from "./logger.js";
import { FileStateStore } from "./state.js";

async function main(): Promise<void> {
  const command = process.argv[2] ?? "login";
  if (command !== "login") {
    console.error("Usage: npm run login");
    process.exitCode = 1;
    return;
  }

  const log = createLogger("login");
  const config = loadConfig(process.env, { requireRuntime: false });
  const store = new FileStateStore(config.statePath);
  const existing = await store.load();
  const client = new IlinkClient({
    baseUrl: config.ilinkApiBaseUrl,
    channelVersion: config.channelVersion,
    botAgent: config.botAgent,
    ...(config.routeTag ? { routeTag: config.routeTag } : {}),
  });

  const abort = new AbortController();
  process.on("SIGINT", () => abort.abort());
  process.on("SIGTERM", () => abort.abort());

  const result = await runQrLogin({
    client,
    state: store,
    log,
    signal: abort.signal,
    timeoutMs: config.loginTimeoutMs,
    localTokens: existing.bot_token ? [existing.bot_token] : [],
    readLine: readStdinLine,
  });

  console.error(result.message);
  if (result.accountId) console.error(`account_id=${result.accountId}`);
  if (result.ownerUserId) console.error(`owner_user_id=${result.ownerUserId}`);
  if (result.baseUrl) console.error(`base_url=${result.baseUrl}`);
  console.error(`state=${config.statePath}`);
  process.exitCode = result.status === "confirmed" || result.status === "already_bound" ? 0 : 1;
}

function readStdinLine(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    process.stderr.write(prompt);
    let buffer = "";
    const onData = (chunk: Buffer | string): void => {
      buffer += chunk.toString();
      if (!buffer.includes("\n")) return;
      process.stdin.off("data", onData);
      process.stdin.pause();
      resolve(buffer.trim());
    };
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", onData);
  });
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : "login failed");
  process.exit(1);
});
