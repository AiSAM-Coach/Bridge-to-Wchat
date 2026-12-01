import { WebhookForwarder } from "./bridge/forwarder.js";
import { MessageDeduper, runPollLoop } from "./bridge/poller.js";
import { startBridgeServer } from "./bridge/server.js";
import { loadConfig } from "./config.js";
import { IlinkClient } from "./ilink/client.js";
import { createLogger } from "./logger.js";
import { AccessGuard, SlidingWindowRateLimiter } from "./security/guard.js";
import { ContextTokenStore, FileStateStore } from "./state.js";

async function main(): Promise<void> {
  const log = createLogger("bridge");
  const config = loadConfig(process.env, { requireRuntime: true });
  const store = new FileStateStore(config.statePath);
  const saved = await store.load();
  if (!saved.bot_token) {
    log.error("No WeChat session in the state file. Run: npm run login");
    process.exitCode = 1;
    return;
  }

  const client = new IlinkClient({
    baseUrl: saved.base_url || config.ilinkApiBaseUrl,
    token: saved.bot_token,
    channelVersion: config.channelVersion,
    botAgent: config.botAgent,
    ...(config.routeTag ? { routeTag: config.routeTag } : {}),
    longPollTimeoutMs: config.getUpdatesTimeoutMs,
  });
  const tokens = new ContextTokenStore(saved.context_tokens);
  const deduper = new MessageDeduper(config.dedupCapacity, saved.recent_message_ids);
  const guard = new AccessGuard(config.allowedUserIds, saved.owner_user_id);
  const inboundLimiter = new SlidingWindowRateLimiter(config.rateLimitMaxInbound, config.rateLimitWindowMs);
  const outboundLimiter = new SlidingWindowRateLimiter(config.rateLimitMaxOutbound, config.rateLimitWindowMs);
  const forwarder = new WebhookForwarder({
    url: config.webhookUrl,
    secret: config.webhookSecret,
    headerName: config.webhookSecretHeader,
  });

  const server = await startBridgeServer({
    host: config.bridgeHost,
    port: config.bridgePort,
    bridgeToken: config.bridgeToken,
    sender: client,
    guard,
    outboundLimiter,
    contextTokens: tokens,
    maxChunkChars: config.messageChunkChars,
    log,
    onContextToken: async () => {
      await store.update((draft) => {
        draft.context_tokens = tokens.toRecord();
      });
    },
  });

  const abort = new AbortController();
  const stop = (signal: string): void => {
    log.info(`received ${signal}, shutting down`);
    abort.abort();
  };
  process.on("SIGINT", () => stop("SIGINT"));
  process.on("SIGTERM", () => stop("SIGTERM"));

  log.info(
    `listening on http://${config.bridgeHost}:${config.bridgePort} account=${saved.account_id ?? "unknown"} allowlist=${guard.mode}`,
  );

  try {
    await client.notifyStart();
  } catch (err) {
    log.warn(`notifyStart failed: ${err instanceof Error ? err.message : "error"}`);
  }

  try {
    await runPollLoop({
      client,
      state: store,
      forwarder,
      guard,
      inboundLimiter,
      contextTokens: tokens,
      deduper,
      signal: abort.signal,
      log,
      sessionPauseMs: config.sessionPauseMs,
      rateLimitWindowMs: config.rateLimitWindowMs,
      getUpdatesTimeoutMs: config.getUpdatesTimeoutMs,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    try {
      await client.notifyStop();
    } catch (err) {
      log.warn(`notifyStop failed: ${err instanceof Error ? err.message : "error"}`);
    }
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : "fatal error";
  console.error(message);
  process.exit(1);
});
