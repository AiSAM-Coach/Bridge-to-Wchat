import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";

import { startBridgeServer, type OutboundSender } from "../src/bridge/server.js";
import { AccessGuard, SlidingWindowRateLimiter } from "../src/security/guard.js";
import { ContextTokenStore } from "../src/state.js";

const TOKEN = "bridge-token-value";
const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
});

async function listen(input: {
  guard: AccessGuard;
  tokens?: ContextTokenStore;
  limiter?: SlidingWindowRateLimiter;
  sender?: OutboundSender;
  maxChunkChars?: number;
}): Promise<{ port: number; sent: Array<{ toUserId: string; text: string; contextToken?: string }> }> {
  const sent: Array<{ toUserId: string; text: string; contextToken?: string }> = [];
  const server = await startBridgeServer({
    host: "127.0.0.1",
    port: 0,
    bridgeToken: TOKEN,
    guard: input.guard,
    outboundLimiter: input.limiter ?? new SlidingWindowRateLimiter(10, 60_000),
    contextTokens: input.tokens ?? new ContextTokenStore({ owner: "cached-token" }),
    maxChunkChars: input.maxChunkChars,
    sender: input.sender ?? {
      async sendMessage(message) {
        sent.push(message);
      },
    },
  });
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected a TCP port");
  return { port: address.port, sent };
}

async function post(
  port: number,
  body: unknown,
  token?: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`http://127.0.0.1:${port}/send`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("bridge HTTP server", () => {
  it("serves health without a token and authenticates /send in constant time", async () => {
    const { port, sent } = await listen({ guard: new AccessGuard([], "owner") });
    const health = await fetch(`http://127.0.0.1:${port}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, service: "grokbot-wechat-bridge" });

    expect((await post(port, { toUserId: "owner", text: "hi" })).status).toBe(401);
    expect((await post(port, { toUserId: "owner", text: "hi" }, "short")).status).toBe(401);
    expect((await post(port, { toUserId: "owner", text: "hi" }, `${TOKEN}-no`)).status).toBe(401);
    expect((await post(port, { toUserId: "owner", text: "hi" }, TOKEN.slice(0, 8))).status).toBe(401);

    const ok = await post(port, { toUserId: "owner", text: "**hello**" }, TOKEN);
    expect(ok.status).toBe(200);
    expect(ok.body.chunks).toBe(1);
    expect(sent).toEqual([{ toUserId: "owner", text: "hello", contextToken: "cached-token" }]);
  });

  it("rejects non-allowlisted recipients with 403 for both binder-only and explicit lists", async () => {
    const binder = await listen({ guard: new AccessGuard([], "owner") });
    expect((await post(binder.port, { toUserId: "stranger", text: "hi" }, TOKEN)).status).toBe(403);

    const explicit = await listen({
      guard: new AccessGuard(["alice"], "owner"),
      tokens: new ContextTokenStore({ alice: "alice-token", owner: "owner-token" }),
    });
    expect((await post(explicit.port, { toUserId: "owner", text: "hi" }, TOKEN)).status).toBe(403);
    const allowed = await post(explicit.port, { toUserId: "alice", text: "hi" }, TOKEN);
    expect(allowed.status).toBe(200);
    expect(explicit.sent[0]?.contextToken).toBe("alice-token");
  });

  it("rate limits outbound sends", async () => {
    const { port } = await listen({
      guard: new AccessGuard([], "owner"),
      limiter: new SlidingWindowRateLimiter(1, 60_000),
    });
    expect((await post(port, { toUserId: "owner", text: "one" }, TOKEN)).status).toBe(200);
    expect((await post(port, { toUserId: "owner", text: "two" }, TOKEN)).status).toBe(429);
  });

  it("requires a context token and chunks a long Markdown reply", async () => {
    const tokens = new ContextTokenStore();
    const missing = await listen({ guard: new AccessGuard([], "owner"), tokens });
    expect((await post(missing.port, { toUserId: "owner", text: "hi" }, TOKEN)).status).toBe(409);

    const { port, sent } = await listen({
      guard: new AccessGuard([], "owner"),
      tokens: new ContextTokenStore(),
      maxChunkChars: 40,
    });
    const text = `**${"A".repeat(30)}.** ${"B".repeat(30)}`;
    const response = await post(port, { toUserId: "owner", text, contextToken: "ctx-live" }, TOKEN);
    expect(response.status).toBe(200);
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.every((message) => message.contextToken === "ctx-live")).toBe(true);
    expect(sent.some((message) => message.text.includes("**"))).toBe(false);
    expect(sent.map((message) => message.text).join("")).toContain("A");
    expect(sent.map((message) => message.text).join("")).toContain("B");
  });

  it("returns 502 when an upstream send fails midway", async () => {
    let calls = 0;
    const { port } = await listen({
      guard: new AccessGuard([], "owner"),
      maxChunkChars: 20,
      sender: {
        async sendMessage() {
          calls += 1;
          if (calls === 2) throw new Error("ilink down");
        },
      },
    });
    const response = await post(
      port,
      { toUserId: "owner", text: `${"甲".repeat(25)}\n\n${"乙".repeat(25)}`, contextToken: "ctx" },
      TOKEN,
    );
    expect(response.status).toBe(502);
    expect(response.body).toMatchObject({ error: "upstream_send_failed", sent: 1 });
  });
});
