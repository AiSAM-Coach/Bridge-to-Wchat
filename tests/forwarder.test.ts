import { describe, expect, it, vi } from "vitest";

import { WebhookForwarder } from "../src/bridge/forwarder.js";

describe("webhook forwarder", () => {
  it("posts the DM event with the configured secret header", async () => {
    const fetchImpl = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers["content-type"]).toBe("application/json");
      expect(headers["X-Grok-Secret"]).toBe("whsec-test");
      expect(JSON.parse(String(init?.body))).toEqual({
        event: "wechat.dm",
        messageId: "m1",
        fromUserId: "owner",
        text: "hello",
        contextToken: "ctx",
        timestamp: 10,
      });
      return new Response("ok", { status: 202 });
    });

    const forwarder = new WebhookForwarder({
      url: "https://example.com/grokbot/wechat",
      secret: "whsec-test",
      headerName: "X-Grok-Secret",
      fetchImpl: fetchImpl as typeof fetch,
    });
    await forwarder.forward({
      event: "wechat.dm",
      messageId: "m1",
      fromUserId: "owner",
      text: "hello",
      contextToken: "ctx",
      timestamp: 10,
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("fails when the webhook is not successful", async () => {
    const fetchImpl = vi.fn(async () => new Response("no", { status: 500 }));
    const forwarder = new WebhookForwarder({
      url: "https://example.com/hook",
      secret: "whsec-test",
      fetchImpl: fetchImpl as typeof fetch,
    });
    await expect(
      forwarder.forward({
        event: "wechat.dm",
        messageId: "m1",
        fromUserId: "owner",
        text: "hello",
        contextToken: "ctx",
        timestamp: 10,
      }),
    ).rejects.toThrow(/HTTP 500/);
  });
});
