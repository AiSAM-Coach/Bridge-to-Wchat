import { describe, expect, it, vi } from "vitest";

import { IlinkClient, SessionPausedError } from "../src/ilink/client.js";
import { DEFAULT_BOT_AGENT, DEFAULT_CHANNEL_VERSION } from "../src/ilink/headers.js";
import { parseIlinkJson } from "../src/ilink/json.js";

const CHANNEL = DEFAULT_CHANNEL_VERSION;
const UIN = Buffer.from([0x00, 0x00, 0x01, 0x00]);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function asUrl(input: string | URL): string {
  return typeof input === "string" ? input : input.toString();
}

function headerMap(init: RequestInit | undefined): Record<string, string> {
  return { ...(init?.headers as Record<string, string> | undefined) };
}

function client(fetchImpl: typeof fetch, extra?: { token?: string; routeTag?: string }): IlinkClient {
  return new IlinkClient({
    baseUrl: "https://ilink.test",
    channelVersion: CHANNEL,
    botAgent: DEFAULT_BOT_AGENT,
    fetchImpl,
    randomBytes: () => UIN,
    ...(extra?.token ? { token: extra.token } : {}),
    ...(extra?.routeTag ? { routeTag: extra.routeTag } : {}),
  });
}

describe("iLink client", () => {
  it("requests a bot_type=3 QR code without Authorization or base_info", async () => {
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(asUrl(input));
      expect(init?.method).toBe("POST");
      expect(url.pathname).toBe("/ilink/bot/get_bot_qrcode");
      expect(url.searchParams.get("bot_type")).toBe("3");
      const headers = headerMap(init);
      expect(headers.AuthorizationType).toBe("ilink_bot_token");
      expect(headers.Authorization).toBeUndefined();
      expect(headers["X-WECHAT-UIN"]).toBe(Buffer.from("256", "utf8").toString("base64"));
      expect(headers["iLink-App-Id"]).toBe("bot");
      expect(headers["iLink-App-ClientVersion"]).toBe("196608");
      const body = JSON.parse(String(init?.body)) as { local_token_list: string[]; base_info?: unknown };
      expect(body.local_token_list).toEqual(["previous-token"]);
      expect(body.base_info).toBeUndefined();
      return json({ qrcode: "qr-value", qrcode_img_content: "https://qr.example/img" });
    });

    const result = await client(fetchImpl as typeof fetch).getBotQrCode({ localTokens: ["previous-token"] });
    expect(result.qrcode).toBe("qr-value");
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("polls QR status with GET and follows an explicit base URL", async () => {
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(asUrl(input));
      expect(init?.method).toBe("GET");
      expect(url.host).toBe("idc.example.test");
      expect(url.pathname).toBe("/ilink/bot/get_qrcode_status");
      expect(url.searchParams.get("qrcode")).toBe("qr value");
      expect(url.searchParams.get("_cradle_hostname")).toBe("g10086");
      const headers = headerMap(init);
      expect(headers.Authorization).toBeUndefined();
      expect(headers.AuthorizationType).toBeUndefined();
      expect(headers["X-WECHAT-UIN"]).toBeUndefined();
      expect(headers.SKRouteTag).toBe("10086");
      return json({ status: "scaned_but_redirect", redirect_host: "idc.example.test" });
    });

    const result = await client(fetchImpl as typeof fetch, { routeTag: "10086" }).getQrCodeStatus({
      qrcode: "qr value",
      baseUrl: "https://idc.example.test",
    });
    expect(result.status).toBe("scaned_but_redirect");
    expect(result.redirect_host).toBe("idc.example.test");
  });

  it("treats a QR status timeout as wait", async () => {
    const fetchImpl = vi.fn(async () => {
      const err = new Error("timeout");
      err.name = "AbortError";
      throw err;
    });
    const result = await client(fetchImpl as typeof fetch).getQrCodeStatus({ qrcode: "qr" });
    expect(result.status).toBe("wait");
  });

  it("posts getupdates with the cursor and base_info, and keeps large message ids", async () => {
    const bigId = "9007199254740993";
    const fetchImpl = vi.fn(async (_input: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        get_updates_buf: string;
        base_info: { channel_version: string; bot_agent: string };
      };
      expect(body.get_updates_buf).toBe("cursor-1");
      expect(body.base_info).toEqual({
        channel_version: CHANNEL,
        bot_agent: DEFAULT_BOT_AGENT,
      });
      expect(headerMap(init).Authorization).toBe("Bearer secret-token");
      const raw = `{"ret":0,"msgs":[{"message_id":${bigId},"from_user_id":"user-1","message_type":1,"message_state":2,"context_token":"ctx","item_list":[{"type":1,"text_item":{"text":"hi"}}]}],"get_updates_buf":"cursor-2"}`;
      return new Response(raw, { status: 200 });
    });

    const result = await client(fetchImpl as typeof fetch, { token: "secret-token" }).getUpdates({
      cursor: "cursor-1",
    });
    expect(result.get_updates_buf).toBe("cursor-2");
    expect(result.msgs?.[0]?.message_id).toBe(bigId);
    expect(result.msgs?.[0]?.context_token).toBe("ctx");
  });

  it("returns an empty page when the long poll aborts on timeout", async () => {
    const fetchImpl = vi.fn(async () => {
      const err = new Error("timeout");
      err.name = "AbortError";
      throw err;
    });
    const result = await client(fetchImpl as typeof fetch, { token: "secret-token" }).getUpdates({
      cursor: "stay",
    });
    expect(result).toMatchObject({ ret: 0, msgs: [], get_updates_buf: "stay" });
  });

  it("pauses the session when getupdates returns -14", async () => {
    const fetchImpl = vi.fn(async () => json({ ret: -14, errcode: -14, errmsg: "session" }));
    await expect(client(fetchImpl as typeof fetch, { token: "secret-token" }).getUpdates()).rejects.toBeInstanceOf(
      SessionPausedError,
    );
  });

  it("sends a text message with context_token and rejects a non-zero ret", async () => {
    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(asUrl(input));
      expect(url.pathname).toBe("/ilink/bot/sendmessage");
      const body = JSON.parse(String(init?.body)) as {
        msg: {
          to_user_id: string;
          from_user_id: string;
          message_type: number;
          message_state: number;
          context_token: string;
          item_list: Array<{ type: number; text_item: { text: string } }>;
        };
        base_info: { channel_version: string };
      };
      expect(body.msg.to_user_id).toBe("owner-1");
      expect(body.msg.from_user_id).toBe("");
      expect(body.msg.message_type).toBe(2);
      expect(body.msg.message_state).toBe(2);
      expect(body.msg.context_token).toBe("ctx-9");
      expect(body.msg.item_list[0]).toEqual({ type: 1, text_item: { text: "Hello" } });
      expect(body.base_info.channel_version).toBe(CHANNEL);
      return json({ ret: 0, errmsg: "" });
    });

    const ok = await client(fetchImpl as typeof fetch, { token: "secret-token" }).sendMessage({
      toUserId: "owner-1",
      text: "Hello",
      contextToken: "ctx-9",
      clientId: "cid-1",
    });
    expect(ok.ret).toBe(0);

    const failing = vi.fn(async () => json({ ret: 7, errmsg: "nope" }));
    await expect(
      client(failing as typeof fetch, { token: "secret-token" }).sendMessage({
        toUserId: "owner-1",
        text: "Hello",
        contextToken: "ctx-9",
      }),
    ).rejects.toThrow(/ret=7/);
  });

  it("quotes uint64 identifiers before they lose precision", () => {
    const parsed = parseIlinkJson<{ message_id: string; note: string }>(
      '{"message_id":9007199254740993,"note":"message_id: 12 stays text"}',
    );
    expect(parsed.message_id).toBe("9007199254740993");
    expect(parsed.note).toBe("message_id: 12 stays text");
  });
});
