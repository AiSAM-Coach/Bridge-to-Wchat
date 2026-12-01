import { randomBytes, randomUUID } from "node:crypto";

import { buildBaseInfo, buildIlinkHeaders, cradleHostname } from "./headers.js";
import { parseIlinkJson } from "./json.js";
import type {
  GetUpdatesResponse,
  NotifyResponse,
  QrCodeResponse,
  QrStatusResponse,
  SendMessageRequest,
  SendMessageResponse,
} from "./types.js";
import { isAbortError } from "../utils/sleep.js";

export class IlinkApiError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = "IlinkApiError";
    if (statusCode !== undefined) this.statusCode = statusCode;
  }
}

/** ret or errcode -14: the backend asked the client to pause the session. */
export class SessionPausedError extends Error {
  constructor() {
    super("iLink session paused (ret/errcode -14)");
    this.name = "SessionPausedError";
  }
}

export interface IlinkClientOptions {
  baseUrl: string;
  token?: string;
  channelVersion: string;
  botAgent?: string;
  routeTag?: string;
  fetchImpl?: typeof fetch;
  longPollTimeoutMs?: number;
  apiTimeoutMs?: number;
  /** Test hook. Production leaves this unset and draws 4 bytes per POST. */
  randomBytes?: (size: number) => Buffer;
}

const MIN_LONG_POLL_MS = 5_000;
const MAX_LONG_POLL_MS = 120_000;

export class IlinkClient {
  private longPollTimeoutMs: number;

  constructor(private readonly options: IlinkClientOptions) {
    assertHttpsBase(options.baseUrl);
    this.longPollTimeoutMs = clampLongPoll(options.longPollTimeoutMs ?? 35_000);
  }

  get baseUrl(): string {
    return this.options.baseUrl;
  }

  /** POST /ilink/bot/get_bot_qrcode?bot_type=3. No Authorization header and no base_info. */
  async getBotQrCode(input?: { localTokens?: readonly string[]; botType?: string }): Promise<QrCodeResponse> {
    const botType = input?.botType?.trim() || "3";
    const localTokens = (input?.localTokens ?? []).map((token) => token.trim()).filter(Boolean).slice(0, 10);
    const body = JSON.stringify({ local_token_list: localTokens });
    const raw = await this.request({
      method: "POST",
      path: "ilink/bot/get_bot_qrcode",
      query: { bot_type: botType },
      body,
      auth: false,
      timeoutMs: this.options.apiTimeoutMs ?? 15_000,
      label: "getBotQrCode",
    });
    const parsed = parseIlinkJson<Partial<QrCodeResponse>>(raw);
    if (!parsed.qrcode || !parsed.qrcode_img_content) {
      throw new IlinkApiError("getBotQrCode response is missing qrcode");
    }
    return { qrcode: parsed.qrcode, qrcode_img_content: parsed.qrcode_img_content };
  }

  /**
   * GET /ilink/bot/get_qrcode_status. Long-poll. Network failures and timeouts
   * become `{ status: "wait" }` so the login loop can continue. An external
   * abort is rethrown.
   */
  async getQrCodeStatus(input: {
    qrcode: string;
    baseUrl?: string;
    verifyCode?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<QrStatusResponse> {
    const query: Record<string, string> = { qrcode: input.qrcode };
    if (input.verifyCode) query.verify_code = input.verifyCode;
    try {
      const raw = await this.request({
        method: "GET",
        path: "ilink/bot/get_qrcode_status",
        query,
        baseUrl: input.baseUrl,
        auth: false,
        timeoutMs: input.timeoutMs ?? 35_000,
        signal: input.signal,
        label: "getQrCodeStatus",
      });
      const parsed = parseIlinkJson<Partial<QrStatusResponse>>(raw);
      return {
        status: parsed.status ?? "wait",
        ...(parsed.bot_token ? { bot_token: parsed.bot_token } : {}),
        ...(parsed.ilink_bot_id ? { ilink_bot_id: parsed.ilink_bot_id } : {}),
        ...(parsed.baseurl ? { baseurl: parsed.baseurl } : {}),
        ...(parsed.ilink_user_id ? { ilink_user_id: parsed.ilink_user_id } : {}),
        ...(parsed.redirect_host ? { redirect_host: parsed.redirect_host } : {}),
      };
    } catch (err) {
      if (input.signal?.aborted || (isAbortError(err) && input.signal?.aborted)) throw err;
      if (isAbortError(err)) return { status: "wait" };
      return { status: "wait" };
    }
  }

  /** POST /ilink/bot/getupdates. A client-side long-poll timeout returns an empty success. */
  async getUpdates(input?: {
    cursor?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<GetUpdatesResponse> {
    const cursor = input?.cursor ?? "";
    const timeoutMs = input?.timeoutMs ?? this.longPollTimeoutMs;
    const body = JSON.stringify({
      get_updates_buf: cursor,
      base_info: buildBaseInfo(this.options.channelVersion, this.options.botAgent),
    });
    try {
      const raw = await this.request({
        method: "POST",
        path: "ilink/bot/getupdates",
        body,
        auth: true,
        timeoutMs,
        signal: input?.signal,
        label: "getUpdates",
      });
      const resp = parseIlinkJson<GetUpdatesResponse>(raw);
      if (resp.ret === -14 || resp.errcode === -14) throw new SessionPausedError();
      if (
        (typeof resp.ret === "number" && resp.ret !== 0) ||
        (typeof resp.errcode === "number" && resp.errcode !== 0)
      ) {
        throw new IlinkApiError(`getUpdates failed ret=${resp.ret ?? 0} errcode=${resp.errcode ?? 0}`);
      }
      if (
        typeof resp.longpolling_timeout_ms === "number" &&
        resp.longpolling_timeout_ms >= MIN_LONG_POLL_MS &&
        resp.longpolling_timeout_ms <= MAX_LONG_POLL_MS
      ) {
        this.longPollTimeoutMs = resp.longpolling_timeout_ms;
      }
      return {
        ret: resp.ret ?? 0,
        msgs: resp.msgs ?? [],
        get_updates_buf: resp.get_updates_buf,
        ...(resp.errcode !== undefined ? { errcode: resp.errcode } : {}),
        ...(resp.errmsg ? { errmsg: resp.errmsg } : {}),
        ...(resp.longpolling_timeout_ms !== undefined
          ? { longpolling_timeout_ms: resp.longpolling_timeout_ms }
          : {}),
      };
    } catch (err) {
      if (input?.signal?.aborted) throw err;
      if (isAbortError(err)) {
        return { ret: 0, msgs: [], get_updates_buf: cursor };
      }
      throw err;
    }
  }

  /** POST /ilink/bot/sendmessage. A non-zero ret throws. A missing ret does not. */
  async sendMessage(input: {
    toUserId: string;
    text: string;
    contextToken?: string;
    clientId?: string;
  }): Promise<SendMessageResponse> {
    const msg: SendMessageRequest["msg"] = {
      from_user_id: "",
      to_user_id: input.toUserId,
      client_id: input.clientId ?? randomUUID(),
      message_type: 2,
      message_state: 2,
      item_list: [{ type: 1, text_item: { text: input.text } }],
    };
    if (input.contextToken) msg.context_token = input.contextToken;
    const payload: SendMessageRequest = {
      msg,
      base_info: buildBaseInfo(this.options.channelVersion, this.options.botAgent),
    };
    const raw = await this.request({
      method: "POST",
      path: "ilink/bot/sendmessage",
      body: JSON.stringify(payload),
      auth: true,
      timeoutMs: this.options.apiTimeoutMs ?? 15_000,
      label: "sendMessage",
    });
    if (!raw.trim()) {
      throw new IlinkApiError("sendMessage returned an empty body");
    }
    const resp = parseIlinkJson<SendMessageResponse>(raw);
    if (typeof resp.ret === "number" && resp.ret !== 0) {
      throw new IlinkApiError(`sendMessage failed ret=${resp.ret}`);
    }
    return resp;
  }

  async notifyStart(): Promise<NotifyResponse> {
    return this.notify("ilink/bot/msg/notifystart");
  }

  async notifyStop(): Promise<NotifyResponse> {
    return this.notify("ilink/bot/msg/notifystop");
  }

  private async notify(path: string): Promise<NotifyResponse> {
    const raw = await this.request({
      method: "POST",
      path,
      body: JSON.stringify({
        base_info: buildBaseInfo(this.options.channelVersion, this.options.botAgent),
      }),
      auth: true,
      timeoutMs: 10_000,
      label: path,
    });
    if (!raw.trim()) return { ret: 0 };
    return parseIlinkJson<NotifyResponse>(raw);
  }

  private buildUrl(path: string, query: Record<string, string | undefined>, baseUrl?: string): URL {
    const root = `${(baseUrl ?? this.options.baseUrl).replace(/\/$/, "")}/`;
    const url = new URL(path.replace(/^\//, ""), root);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    const cradle = cradleHostname(this.options.routeTag);
    if (cradle) url.searchParams.set("_cradle_hostname", cradle);
    return url;
  }

  private async request(input: {
    method: "GET" | "POST";
    path: string;
    query?: Record<string, string | undefined>;
    body?: string;
    baseUrl?: string;
    auth: boolean;
    timeoutMs?: number;
    signal?: AbortSignal;
    label: string;
  }): Promise<string> {
    const url = this.buildUrl(input.path, input.query ?? {}, input.baseUrl);
    const headers = buildIlinkHeaders({
      kind: input.method === "GET" ? "get" : "post",
      channelVersion: this.options.channelVersion,
      routeTag: this.options.routeTag,
      token: input.auth ? this.options.token : undefined,
      uinBytes: input.method === "POST" ? (this.options.randomBytes ?? randomBytes)(4) : undefined,
    });
    const controller = new AbortController();
    const timer =
      input.timeoutMs && input.timeoutMs > 0
        ? setTimeout(() => controller.abort(), input.timeoutMs)
        : undefined;
    const onAbort = (): void => controller.abort();
    if (input.signal) {
      if (input.signal.aborted) controller.abort();
      else input.signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const fetchImpl = this.options.fetchImpl ?? fetch;
      const response = await fetchImpl(url, {
        method: input.method,
        headers,
        ...(input.body !== undefined ? { body: input.body } : {}),
        signal: controller.signal,
      });
      const raw = await response.text();
      if (!response.ok) {
        throw new IlinkApiError(`${input.label} HTTP ${response.status}`, response.status);
      }
      return raw;
    } finally {
      if (timer) clearTimeout(timer);
      input.signal?.removeEventListener("abort", onAbort);
    }
  }
}

function assertHttpsBase(baseUrl: string): void {
  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new IlinkApiError("invalid iLink API base URL");
  }
  if (parsed.protocol !== "https:") {
    throw new IlinkApiError("iLink API base URL must use https");
  }
}

function clampLongPoll(value: number): number {
  if (!Number.isFinite(value)) return 35_000;
  return Math.min(MAX_LONG_POLL_MS, Math.max(MIN_LONG_POLL_MS, Math.floor(value)));
}

/** `scaned_but_redirect` carries a host. Reject anything that is not a host[:port]. */
export function redirectBaseUrl(host: string | undefined): string | undefined {
  const trimmed = host?.trim() ?? "";
  if (!trimmed || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) return undefined;
  if (trimmed.includes("://")) return undefined;
  return `https://${trimmed}`;
}
