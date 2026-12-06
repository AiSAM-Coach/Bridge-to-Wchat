import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

import type { BaseInfo } from "./types.js";

export const ILINK_APP_ID = "bot";
export const DEFAULT_API_BASE_URL = "https://ilinkai.weixin.qq.com";
const { version } = createRequire(import.meta.url)("../../package.json") as { version: string };
export const BRIDGE_VERSION = version;
export const DEFAULT_CHANNEL_VERSION = `3.0.0/grokbot-wechat-bridge-${BRIDGE_VERSION}`;
export const DEFAULT_BOT_AGENT = `GrokBotWechatBridge/${BRIDGE_VERSION}`;

const PRODUCT_RE = /^[A-Za-z0-9_.-]{1,32}\/[A-Za-z0-9_.+-]{1,32}$/;
const COMMENT_RE = /^[\x20-\x27\x2A-\x7E]{1,64}$/;
const BOT_AGENT_MAX_BYTES = 256;

/**
 * iLink-App-ClientVersion is uint32 `0x00MMNNPP` sent as a decimal string.
 * `1.0.11` -> `0x0001000B` -> `65547`. A suffix after major.minor.patch is ignored.
 * Unrecognized strings encode as `0`.
 */
export function encodeClientVersion(version: string): string {
  const match = /^[vV]?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return "0";
  const major = Number(match[1]) & 0xff;
  const minor = Number(match[2]) & 0xff;
  const patch = Number(match[3]) & 0xff;
  const value = (major << 16) | (minor << 8) | patch;
  return String(value >>> 0);
}

/** Random uint32, decimal string, then standard base64. A fresh value per request. */
export function randomWechatUin(bytes?: Buffer): string {
  const buf = bytes ?? randomBytes(4);
  if (buf.length < 4) {
    throw new Error("X-WECHAT-UIN requires 4 random bytes");
  }
  const uint32 = buf.subarray(0, 4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf8").toString("base64");
}

/** `10086` becomes `g10086`. A value that already starts with `g` is kept. */
export function cradleHostname(routeTag: string | undefined): string | undefined {
  const value = routeTag?.trim();
  if (!value) return undefined;
  return value.startsWith("g") ? value : `g${value}`;
}

/**
 * Observability token, not an auth credential. Invalid input falls back to
 * this bridge's own product token rather than pretending to be OpenClaw.
 */
export function sanitizeBotAgent(raw: string | undefined, fallback = DEFAULT_BOT_AGENT): string {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  const rawTokens = trimmed.split(/\s+/);
  const tokens: string[] = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i] ?? "";
    if (tok.startsWith("(") && !tok.endsWith(")")) {
      let acc = tok;
      while (i + 1 < rawTokens.length && !acc.endsWith(")")) {
        i += 1;
        acc += ` ${rawTokens[i] ?? ""}`;
      }
      tokens.push(acc);
    } else {
      tokens.push(tok);
    }
  }

  const accepted: string[] = [];
  let pending: string | null = null;
  for (const tok of tokens) {
    if (tok.startsWith("(") && tok.endsWith(")")) {
      const inner = tok.slice(1, -1);
      if (pending && COMMENT_RE.test(inner)) {
        accepted.push(`${pending} (${inner})`);
        pending = null;
      } else if (pending) {
        accepted.push(pending);
        pending = null;
      }
      continue;
    }
    if (pending) {
      accepted.push(pending);
      pending = null;
    }
    if (PRODUCT_RE.test(tok)) pending = tok;
  }
  if (pending) accepted.push(pending);
  if (accepted.length === 0) return fallback;

  const joined = accepted.join(" ");
  if (Buffer.byteLength(joined, "utf8") <= BOT_AGENT_MAX_BYTES) return joined;

  const truncated: string[] = [];
  let len = 0;
  for (const token of accepted) {
    const add = (truncated.length === 0 ? 0 : 1) + Buffer.byteLength(token, "utf8");
    if (len + add > BOT_AGENT_MAX_BYTES) break;
    truncated.push(token);
    len += add;
  }
  return truncated.length > 0 ? truncated.join(" ") : fallback;
}

export function buildBaseInfo(channelVersion: string, botAgent?: string): BaseInfo {
  return {
    channel_version: channelVersion,
    bot_agent: sanitizeBotAgent(botAgent),
  };
}

export interface HeaderInput {
  /** QR status polling is a GET and omits auth headers. JSON methods are POST. */
  kind: "post" | "get";
  channelVersion: string;
  routeTag?: string;
  appId?: string;
  /** Include only on authenticated bot calls. QR login omits it. */
  token?: string;
  /** 4 bytes used for X-WECHAT-UIN. Generated when omitted on POST. */
  uinBytes?: Buffer;
}

export function buildIlinkHeaders(input: HeaderInput): Record<string, string> {
  const headers: Record<string, string> = {
    "iLink-App-Id": input.appId?.trim() || ILINK_APP_ID,
    "iLink-App-ClientVersion": encodeClientVersion(input.channelVersion),
  };
  const routeTag = input.routeTag?.trim();
  if (routeTag) headers.SKRouteTag = routeTag;

  if (input.kind === "get") return headers;

  headers["Content-Type"] = "application/json";
  headers.AuthorizationType = "ilink_bot_token";
  headers["X-WECHAT-UIN"] = randomWechatUin(input.uinBytes);
  const token = input.token?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}
