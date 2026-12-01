import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import type { Logger } from "../logger.js";
import { silentLogger } from "../logger.js";
import { AccessGuard, readBearerToken, SlidingWindowRateLimiter, tokensMatch } from "../security/guard.js";
import { prepareWechatText } from "../utils/format.js";

export interface OutboundSender {
  sendMessage(input: { toUserId: string; text: string; contextToken?: string }): Promise<unknown>;
}

export interface ContextTokenLookup {
  get(userId: string): string | undefined;
  set(userId: string, token: string): void;
}

export interface BridgeServerOptions {
  host: string;
  port: number;
  bridgeToken: string;
  sender: OutboundSender;
  guard: AccessGuard;
  outboundLimiter: SlidingWindowRateLimiter;
  contextTokens: ContextTokenLookup;
  maxChunkChars?: number;
  maxChunks?: number;
  bodyLimitBytes?: number;
  log?: Logger;
  onContextToken?: (userId: string, token: string) => Promise<void> | void;
}

const DEFAULT_BODY_LIMIT = 48 * 1024;
const DEFAULT_MAX_CHUNKS = 20;

export function startBridgeServer(options: BridgeServerOptions): Promise<Server> {
  const log = options.log ?? silentLogger;
  const server = createServer((req, res) => {
    void handleRequest(req, res, options, log).catch((err) => {
      log.error(`request failed: ${err instanceof Error ? err.message : "error"}`);
      if (!res.headersSent) sendJson(res, 500, { error: "internal_error" });
      else res.end();
    });
  });
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve(server);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(options.port, options.host);
  });
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: BridgeServerOptions,
  log: Logger,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const path = url.pathname;

  if (req.method === "GET" && path === "/health") {
    sendJson(res, 200, { ok: true, service: "grokbot-wechat-bridge" });
    return;
  }

  if (path !== "/send") {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method_not_allowed" });
    return;
  }

  const provided = readBearerToken(headerValue(req.headers.authorization));
  if (!tokensMatch(provided, options.bridgeToken)) {
    sendJson(res, 401, { error: "unauthorized" });
    return;
  }

  let raw: string;
  try {
    raw = await readBody(req, options.bodyLimitBytes ?? DEFAULT_BODY_LIMIT);
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 413) {
      sendJson(res, 413, { error: "payload_too_large" });
      return;
    }
    throw err;
  }

  let payload: unknown;
  try {
    payload = raw ? (JSON.parse(raw) as unknown) : {};
  } catch {
    sendJson(res, 400, { error: "invalid_json" });
    return;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    sendJson(res, 400, { error: "invalid_request" });
    return;
  }
  const body = payload as { toUserId?: unknown; text?: unknown; contextToken?: unknown };
  if (!isUserId(body.toUserId) || typeof body.text !== "string" || body.text.trim().length === 0) {
    sendJson(res, 400, { error: "invalid_request" });
    return;
  }
  if (body.text.length > 40_000) {
    sendJson(res, 400, { error: "invalid_request" });
    return;
  }
  if (body.contextToken !== undefined && (typeof body.contextToken !== "string" || body.contextToken.length > 512)) {
    sendJson(res, 400, { error: "invalid_request" });
    return;
  }

  const toUserId = body.toUserId.trim();
  if (!options.guard.isAllowed(toUserId)) {
    sendJson(res, 403, { error: "recipient_not_allowed" });
    return;
  }
  if (!options.outboundLimiter.allow(`out:${toUserId}`)) {
    sendJson(res, 429, { error: "rate_limited" });
    return;
  }

  const explicit = typeof body.contextToken === "string" ? body.contextToken.trim() : "";
  const contextToken = explicit || options.contextTokens.get(toUserId) || "";
  if (!contextToken) {
    sendJson(res, 409, { error: "context_token_required" });
    return;
  }
  if (explicit) {
    options.contextTokens.set(toUserId, explicit);
    await options.onContextToken?.(toUserId, explicit);
  }

  const chunks = prepareWechatText(body.text, options.maxChunkChars ?? 1800);
  if (chunks.length === 0) {
    sendJson(res, 400, { error: "empty_text" });
    return;
  }
  if (chunks.length > (options.maxChunks ?? DEFAULT_MAX_CHUNKS)) {
    sendJson(res, 400, { error: "reply_too_long" });
    return;
  }

  let sent = 0;
  try {
    for (const text of chunks) {
      await options.sender.sendMessage({ toUserId, text, contextToken });
      sent += 1;
    }
  } catch (err) {
    log.warn(`send failed after ${sent} chunk(s): ${err instanceof Error ? err.message : "error"}`);
    sendJson(res, 502, { error: "upstream_send_failed", sent });
    return;
  }

  sendJson(res, 200, { ok: true, chunks: sent });
}

function isUserId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 128 && !/[\u0000-\u001f]/.test(trimmed);
}

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        const err = new Error("payload_too_large");
        (err as { statusCode?: number }).statusCode = 413;
        req.destroy();
        fail(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => fail(err));
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(payload);
}
