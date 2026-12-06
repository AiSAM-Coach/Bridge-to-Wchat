import { readFileSync } from "node:fs";

import { DEFAULT_API_BASE_URL, DEFAULT_BOT_AGENT, DEFAULT_CHANNEL_VERSION } from "./ilink/headers.js";

export const DEFAULT_WEBHOOK_SECRET_HEADER = "X-Webhook-Secret";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface BridgeConfig {
  ilinkApiBaseUrl: string;
  channelVersion: string;
  botAgent: string;
  routeTag?: string;
  webhookUrl: string;
  webhookSecret: string;
  webhookSecretHeader: string;
  bridgeHost: string;
  bridgePort: number;
  bridgeToken: string;
  /** Empty means binder-only. */
  allowedUserIds: string[];
  statePath: string;
  rateLimitWindowMs: number;
  rateLimitMaxInbound: number;
  rateLimitMaxOutbound: number;
  messageChunkChars: number;
  dedupCapacity: number;
  getUpdatesTimeoutMs: number;
  sessionPauseMs: number;
  loginTimeoutMs: number;
}

export interface LoadConfigOptions {
  requireRuntime?: boolean;
  /** `false` skips the .env file. Default reads `.env` from the working directory. */
  envFile?: string | false;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, options: LoadConfigOptions = {}): BridgeConfig {
  if (options.envFile !== false) {
    const path = options.envFile ?? ".env";
    applyEnvFile(env, path);
  }

  const ilinkApiBaseUrl = (env.ILINK_API_BASE_URL?.trim() || DEFAULT_API_BASE_URL).replace(/\/$/, "");
  assertHttpsUrl(ilinkApiBaseUrl, "ILINK_API_BASE_URL");

  const channelVersion = env.ILINK_CHANNEL_VERSION?.trim() || DEFAULT_CHANNEL_VERSION;
  const botAgent = env.ILINK_BOT_AGENT?.trim() || DEFAULT_BOT_AGENT;
  const routeTag = env.ILINK_ROUTE_TAG?.trim() || undefined;
  const webhookUrl = env.GROKBOT_WEBHOOK_URL?.trim() ?? "";
  const webhookSecret = env.GROKBOT_WEBHOOK_SECRET ?? "";
  const webhookSecretHeader = env.GROKBOT_WEBHOOK_SECRET_HEADER?.trim() || DEFAULT_WEBHOOK_SECRET_HEADER;
  const bridgeHost = env.BRIDGE_HOST?.trim() || "127.0.0.1";
  const bridgePort = intEnv(env, "BRIDGE_PORT", 8787, 1, 65535);
  const bridgeToken = env.BRIDGE_TOKEN?.trim() ?? "";
  const statePath = env.STATE_PATH?.trim() || "./data/state.json";

  if (!/^[A-Za-z0-9-]+$/.test(webhookSecretHeader)) {
    throw new ConfigError("GROKBOT_WEBHOOK_SECRET_HEADER must be a token of letters, digits, and hyphens");
  }
  if (routeTag && !/^[A-Za-z0-9._:-]+$/.test(routeTag)) {
    throw new ConfigError("ILINK_ROUTE_TAG contains unsupported characters");
  }

  const config: BridgeConfig = {
    ilinkApiBaseUrl,
    channelVersion,
    botAgent,
    ...(routeTag ? { routeTag } : {}),
    webhookUrl,
    webhookSecret,
    webhookSecretHeader,
    bridgeHost,
    bridgePort,
    bridgeToken,
    allowedUserIds: parseList(env.ALLOWED_USER_IDS),
    statePath,
    rateLimitWindowMs: intEnv(env, "RATE_LIMIT_WINDOW_MS", 60_000, 1_000, 3_600_000),
    rateLimitMaxInbound: intEnv(env, "RATE_LIMIT_MAX_INBOUND", 20, 1, 1_000),
    rateLimitMaxOutbound: intEnv(env, "RATE_LIMIT_MAX_OUTBOUND", 12, 1, 1_000),
    messageChunkChars: intEnv(env, "MESSAGE_CHUNK_CHARS", 1800, 200, 4_000),
    dedupCapacity: intEnv(env, "DEDUP_CAPACITY", 2_000, 100, 20_000),
    getUpdatesTimeoutMs: intEnv(env, "GETUPDATES_TIMEOUT_MS", 35_000, 5_000, 120_000),
    sessionPauseMs: intEnv(env, "SESSION_PAUSE_MS", 3_600_000, 0, 86_400_000),
    loginTimeoutMs: intEnv(env, "LOGIN_TIMEOUT_MS", 480_000, 1_000, 3_600_000),
  };

  if (options.requireRuntime) {
    const missing: string[] = [];
    if (!config.webhookUrl) missing.push("GROKBOT_WEBHOOK_URL");
    if (!config.webhookSecret) missing.push("GROKBOT_WEBHOOK_SECRET");
    if (!config.bridgeToken) missing.push("BRIDGE_TOKEN");
    if (missing.length > 0) {
      throw new ConfigError(`Missing required environment: ${missing.join(", ")}. Copy .env.example and run scripts/setup.sh.`);
    }
    assertWebhookUrl(config.webhookUrl);
  } else if (config.webhookUrl) {
    assertWebhookUrl(config.webhookUrl);
  }

  return config;
}

export function assertWebhookUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError("GROKBOT_WEBHOOK_URL is not a valid URL");
  }
  const local =
    url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "::1";
  if (url.protocol === "https:") return url;
  if (url.protocol === "http:" && local) return url;
  throw new ConfigError("GROKBOT_WEBHOOK_URL must be https, or http on localhost");
}

function assertHttpsUrl(raw: string, name: string): void {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`${name} is not a valid URL`);
  }
  if (url.protocol !== "https:") throw new ConfigError(`${name} must use https`);
}

export function applyEnvFile(env: NodeJS.ProcessEnv, path: string): void {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return;
    throw new ConfigError(`Cannot read ${path} (${code ?? "error"})`);
  }
  for (const line of contents.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (env[key] !== undefined && env[key] !== "") continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    env[key] = value;
  }
}

function parseList(raw: string | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  for (const part of raw.split(",")) {
    const id = part.trim();
    if (id) seen.add(id);
  }
  return [...seen];
}

function intEnv(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${key} must be an integer from ${min} to ${max}`);
  }
  return value;
}
