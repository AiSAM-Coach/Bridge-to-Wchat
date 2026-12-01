import type { IlinkClient } from "../ilink/client.js";
import { SessionPausedError } from "../ilink/client.js";
import type { WeixinMessage } from "../ilink/types.js";
import type { Logger } from "../logger.js";
import { silentLogger } from "../logger.js";
import type { ContextTokenStore, StateStore } from "../state.js";
import { ContextTokenStore as TokenStore } from "../state.js";
import { AccessGuard, SlidingWindowRateLimiter } from "../security/guard.js";
import { isAbortError } from "../utils/sleep.js";
import { abortableSleep } from "../utils/sleep.js";
import type { WebhookForwarder, WechatDmEvent } from "./forwarder.js";

export class InboundRateLimitError extends Error {
  constructor() {
    super("inbound rate limit");
    this.name = "InboundRateLimitError";
  }
}

export class MessageDeduper {
  private readonly ids: string[] = [];
  private readonly seen = new Set<string>();

  constructor(
    private readonly capacity: number,
    initial: readonly string[] = [],
  ) {
    for (const id of initial) this.remember(id);
  }

  has(id: string): boolean {
    return this.seen.has(id);
  }

  remember(id: string): void {
    if (!id || this.seen.has(id)) return;
    this.seen.add(id);
    this.ids.push(id);
    while (this.ids.length > this.capacity) {
      const removed = this.ids.shift();
      if (removed) this.seen.delete(removed);
    }
  }

  snapshot(): string[] {
    return [...this.ids];
  }
}

export interface PollLoopOptions {
  client: IlinkClient;
  state: StateStore;
  forwarder: Pick<WebhookForwarder, "forward">;
  guard: AccessGuard;
  inboundLimiter: SlidingWindowRateLimiter;
  signal?: AbortSignal;
  log?: Logger;
  contextTokens?: ContextTokenStore;
  deduper?: MessageDeduper;
  dedupCapacity?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  sessionPauseMs?: number;
  rateLimitWindowMs?: number;
  getUpdatesTimeoutMs?: number;
  /** Stop after this many getUpdates attempts. Omit for a continuous loop. */
  maxCycles?: number;
}

export async function runPollLoop(options: PollLoopOptions): Promise<void> {
  const log = options.log ?? silentLogger;
  const saved = await options.state.load();
  const tokens = options.contextTokens ?? new TokenStore(saved.context_tokens);
  const deduper =
    options.deduper ?? new MessageDeduper(options.dedupCapacity ?? 2_000, saved.recent_message_ids);
  const sleep = options.sleep ?? ((ms: number) => abortableSleep(ms, options.signal));
  const initialBackoff = options.initialBackoffMs ?? 1_000;
  const maxBackoff = options.maxBackoffMs ?? 30_000;
  const sessionPauseMs = options.sessionPauseMs ?? 3_600_000;
  const rateWindow = options.rateLimitWindowMs ?? 60_000;
  let cursor = saved.sync_cursor ?? "";
  let backoff = initialBackoff;
  let dirty = false;
  let cycles = 0;

  const persist = async (): Promise<void> => {
    if (!dirty) return;
    await options.state.update((draft) => {
      draft.sync_cursor = cursor;
      draft.context_tokens = tokens.toRecord();
      draft.recent_message_ids = deduper.snapshot();
    });
    dirty = false;
  };

  while (!options.signal?.aborted) {
    if (options.maxCycles !== undefined && cycles >= options.maxCycles) break;
    cycles += 1;
    try {
      const response = await options.client.getUpdates({
        cursor,
        ...(options.getUpdatesTimeoutMs !== undefined ? { timeoutMs: options.getUpdatesTimeoutMs } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
      if (options.signal?.aborted) break;

      for (const message of response.msgs ?? []) {
        await handleInbound(message, {
          deduper,
          tokens,
          guard: options.guard,
          limiter: options.inboundLimiter,
          forwarder: options.forwarder,
          now: options.now ?? Date.now,
          mark() {
            dirty = true;
          },
        });
      }

      const next = response.get_updates_buf;
      if (typeof next === "string" && next.length > 0 && next !== cursor) {
        cursor = next;
        dirty = true;
      }
      await persist();
      backoff = initialBackoff;
    } catch (err) {
      if (options.signal?.aborted || isAbortError(err)) break;
      await persist();
      if (err instanceof SessionPausedError) {
        log.warn("iLink asked the session to pause (ret/errcode -14)");
        await sleep(sessionPauseMs);
        continue;
      }
      if (err instanceof InboundRateLimitError) {
        log.warn("inbound rate limit reached; holding the cursor and retrying");
        await sleep(Math.max(backoff, rateWindow));
        continue;
      }
      const reason = err instanceof Error ? err.message : "unknown error";
      log.warn(`getUpdates failed: ${reason}`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, maxBackoff);
    }
  }

  await persist();
}

interface HandleContext {
  deduper: MessageDeduper;
  tokens: ContextTokenStore;
  guard: AccessGuard;
  limiter: SlidingWindowRateLimiter;
  forwarder: Pick<WebhookForwarder, "forward">;
  now: () => number;
  mark: () => void;
}

async function handleInbound(message: WeixinMessage, ctx: HandleContext): Promise<void> {
  const id = message.message_id ? String(message.message_id) : undefined;
  if (id && ctx.deduper.has(id)) return;

  const from = message.from_user_id?.trim() ?? "";
  const text = extractText(message);
  const direct = isDirectUserMessage(message);
  const partial = message.message_state === 1;

  const remember = (): void => {
    if (!id || partial) return;
    ctx.deduper.remember(id);
    ctx.mark();
  };

  if (!direct || !from) {
    remember();
    return;
  }

  if (!ctx.guard.isAllowed(from)) {
    remember();
    return;
  }

  if (message.context_token) {
    ctx.tokens.set(from, message.context_token);
    ctx.mark();
  }

  if (!text || partial) {
    remember();
    return;
  }

  if (!ctx.limiter.allow(`in:${from}`)) throw new InboundRateLimitError();

  const event: WechatDmEvent = {
    event: "wechat.dm",
    messageId: id ?? "",
    fromUserId: from,
    text,
    contextToken: message.context_token ?? ctx.tokens.get(from) ?? "",
    timestamp: typeof message.create_time_ms === "number" ? message.create_time_ms : ctx.now(),
  };
  await ctx.forwarder.forward(event);
  remember();
}

export function isDirectUserMessage(message: WeixinMessage): boolean {
  if (message.group_id?.trim()) return false;
  if (message.message_type === 2) return false;
  return true;
}

export function extractText(message: WeixinMessage): string {
  const parts: string[] = [];
  for (const item of message.item_list ?? []) {
    if (item.type === 1 && item.text_item?.text) parts.push(item.text_item.text);
  }
  return parts.join("\n").trim();
}
