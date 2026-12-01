import { describe, expect, it } from "vitest";

import { InboundRateLimitError, MessageDeduper, runPollLoop } from "../src/bridge/poller.js";
import type { WechatDmEvent } from "../src/bridge/forwarder.js";
import { SessionPausedError, type IlinkClient } from "../src/ilink/client.js";
import type { GetUpdatesResponse, WeixinMessage } from "../src/ilink/types.js";
import { AccessGuard, SlidingWindowRateLimiter } from "../src/security/guard.js";
import { MemoryStateStore } from "../src/state.js";

function textMessage(input: {
  id: string;
  from?: string;
  text?: string;
  token?: string;
  type?: number;
  state?: number;
  groupId?: string;
}): WeixinMessage {
  return {
    message_id: input.id,
    from_user_id: input.from ?? "owner",
    message_type: input.type ?? 1,
    message_state: input.state ?? 2,
    ...(input.token ? { context_token: input.token } : {}),
    ...(input.groupId ? { group_id: input.groupId } : {}),
    create_time_ms: 1_700_000_000_000,
    item_list: input.text === undefined ? [] : [{ type: 1, text_item: { text: input.text } }],
  };
}

function client(getUpdates: (cursor: string) => Promise<GetUpdatesResponse>): IlinkClient {
  return {
    async getUpdates(input?: { cursor?: string }) {
      return getUpdates(input?.cursor ?? "");
    },
  } as IlinkClient;
}

describe("poller", () => {
  it("deduplicates message ids, checkpoints the cursor, and caches context tokens", async () => {
    const events: WechatDmEvent[] = [];
    const state = new MemoryStateStore({ sync_cursor: "c0", owner_user_id: "owner" });
    let calls = 0;
    await runPollLoop({
      client: client(async (cursor) => {
        calls += 1;
        expect(cursor).toBe(calls === 1 ? "c0" : "c1");
        if (calls === 1) {
          return {
            ret: 0,
            get_updates_buf: "c1",
            msgs: [
              textMessage({ id: "1", text: "hello", token: "ctx-a" }),
              textMessage({ id: "1", text: "hello", token: "ctx-a" }),
              textMessage({ id: "2", text: "again", token: "ctx-b" }),
            ],
          };
        }
        return {
          ret: 0,
          get_updates_buf: "c1",
          msgs: [textMessage({ id: "1", text: "hello", token: "ctx-a" }), textMessage({ id: "2", text: "again", token: "ctx-b" })],
        };
      }),
      state,
      forwarder: {
        async forward(event) {
          events.push(event);
        },
      },
      guard: new AccessGuard([], "owner"),
      inboundLimiter: new SlidingWindowRateLimiter(20, 60_000),
      maxCycles: 2,
      sleep: async () => {},
    });

    expect(events.map((event) => event.messageId)).toEqual(["1", "2"]);
    expect(events[0]).toMatchObject({
      event: "wechat.dm",
      fromUserId: "owner",
      text: "hello",
      contextToken: "ctx-a",
      timestamp: 1_700_000_000_000,
    });
    expect(events[1]?.contextToken).toBe("ctx-b");
    expect(state.state.sync_cursor).toBe("c1");
    expect(state.state.context_tokens).toEqual({ owner: "ctx-b" });
    expect(state.state.recent_message_ids).toEqual(["1", "2"]);
  });

  it("drops group chats and non-allowlisted DMs without forwarding them", async () => {
    const events: WechatDmEvent[] = [];
    const state = new MemoryStateStore({ sync_cursor: "" });
    await runPollLoop({
      client: client(async () => ({
        ret: 0,
        get_updates_buf: "c-next",
        msgs: [
          textMessage({ id: "g", text: "room", groupId: "room-1", token: "nope" }),
          textMessage({ id: "s", from: "stranger", text: "hi", token: "stranger-token" }),
          textMessage({ id: "b", text: "bot echo", type: 2, token: "bot" }),
        ],
      })),
      state,
      forwarder: {
        async forward(event) {
          events.push(event);
        },
      },
      guard: new AccessGuard([], "owner"),
      inboundLimiter: new SlidingWindowRateLimiter(20, 60_000),
      maxCycles: 1,
      sleep: async () => {},
    });

    expect(events).toEqual([]);
    expect(state.state.sync_cursor).toBe("c-next");
    expect(state.state.context_tokens).toEqual({});
    expect(state.state.recent_message_ids).toEqual(["g", "s", "b"]);
  });

  it("does not advance the cursor when the webhook forward fails", async () => {
    const state = new MemoryStateStore({ sync_cursor: "old" });
    await runPollLoop({
      client: client(async () => ({
        ret: 0,
        get_updates_buf: "new",
        msgs: [textMessage({ id: "9", text: "ping", token: "ctx" })],
      })),
      state,
      forwarder: {
        async forward() {
          throw new Error("webhook down");
        },
      },
      guard: new AccessGuard(["owner"], undefined),
      inboundLimiter: new SlidingWindowRateLimiter(20, 60_000),
      maxCycles: 1,
      sleep: async () => {},
    });

    expect(state.state.sync_cursor).toBe("old");
    expect(state.state.recent_message_ids).toEqual([]);
    expect(state.state.context_tokens.owner).toBe("ctx");
  });

  it("holds the cursor when the inbound rate limit is hit and pauses on errcode -14", async () => {
    const slept: number[] = [];
    const forwarded: string[] = [];
    const state = new MemoryStateStore({ sync_cursor: "c0" });
    let calls = 0;
    await runPollLoop({
      client: client(async () => {
        calls += 1;
        if (calls === 1) {
          return {
            ret: 0,
            get_updates_buf: "c-limited",
            msgs: [
              textMessage({ id: "a", text: "one", token: "t" }),
              textMessage({ id: "b", text: "two", token: "t" }),
            ],
          };
        }
        throw new SessionPausedError();
      }),
      state,
      forwarder: {
        async forward(event) {
          forwarded.push(event.messageId);
        },
      },
      guard: new AccessGuard([], "owner"),
      inboundLimiter: new SlidingWindowRateLimiter(1, 60_000),
      maxCycles: 2,
      rateLimitWindowMs: 5_000,
      sessionPauseMs: 3_600_000,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });

    expect(forwarded).toEqual(["a"]);
    expect(state.state.sync_cursor).toBe("c0");
    expect(state.state.recent_message_ids).toEqual(["a"]);
    expect(slept).toEqual([5_000, 3_600_000]);
    expect(new InboundRateLimitError().name).toBe("InboundRateLimitError");
  });

  it("forgets message ids past the dedupe capacity", () => {
    const deduper = new MessageDeduper(2);
    deduper.remember("a");
    deduper.remember("b");
    deduper.remember("c");
    expect(deduper.has("a")).toBe(false);
    expect(deduper.snapshot()).toEqual(["b", "c"]);
  });
});
