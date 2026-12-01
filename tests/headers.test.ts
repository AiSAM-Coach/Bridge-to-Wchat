import { describe, expect, it } from "vitest";

import {
  buildBaseInfo,
  buildIlinkHeaders,
  cradleHostname,
  encodeClientVersion,
  randomWechatUin,
  sanitizeBotAgent,
} from "../src/ilink/headers.js";

describe("iLink headers", () => {
  it("encodes 0x00MMNNPP as a decimal string and ignores the suffix", () => {
    expect(encodeClientVersion("1.0.11")).toBe("65547");
    expect(encodeClientVersion("3.0.0/grokbot-wechat-bridge-0.1.0")).toBe("196608");
    expect(encodeClientVersion("v3.0.1-rc.1")).toBe(String((3 << 16) | (0 << 8) | 1));
    expect(encodeClientVersion("unknown")).toBe("0");
  });

  it("base64-encodes the decimal form of a uint32 for X-WECHAT-UIN", () => {
    const header = randomWechatUin(Buffer.from([0x00, 0x00, 0x00, 0x01]));
    expect(header).toBe(Buffer.from("1", "utf8").toString("base64"));
    expect(Buffer.from(header, "base64").toString("utf8")).toBe("1");

    const zero = randomWechatUin(Buffer.from([0, 0, 0, 0]));
    expect(Buffer.from(zero, "base64").toString("utf8")).toBe("0");
  });

  it("sets AuthorizationType, app id, and client version on JSON posts", () => {
    const headers = buildIlinkHeaders({
      kind: "post",
      channelVersion: "3.0.0/grokbot-wechat-bridge-0.1.0",
      token: "bot-token",
      routeTag: "10086",
      uinBytes: Buffer.from([0, 0, 0, 7]),
    });
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.AuthorizationType).toBe("ilink_bot_token");
    expect(headers.Authorization).toBe("Bearer bot-token");
    expect(headers["iLink-App-Id"]).toBe("bot");
    expect(headers["iLink-App-ClientVersion"]).toBe("196608");
    expect(headers.SKRouteTag).toBe("10086");
    expect(headers["X-WECHAT-UIN"]).toBe(Buffer.from("7", "utf8").toString("base64"));
  });

  it("omits auth headers on QR status GET and omits Authorization when no token is set", () => {
    const headers = buildIlinkHeaders({
      kind: "get",
      channelVersion: "3.0.0",
      routeTag: "g10086",
    });
    expect(headers.Authorization).toBeUndefined();
    expect(headers.AuthorizationType).toBeUndefined();
    expect(headers["X-WECHAT-UIN"]).toBeUndefined();
    expect(headers["Content-Type"]).toBeUndefined();
    expect(headers.SKRouteTag).toBe("g10086");
    expect(cradleHostname("10086")).toBe("g10086");
    expect(cradleHostname("g10086")).toBe("g10086");
    expect(cradleHostname("  ")).toBeUndefined();
  });

  it("builds base_info and falls back when bot_agent is not a product token", () => {
    expect(buildBaseInfo("3.0.0/grokbot-wechat-bridge-0.1.0", "GrokBotWechatBridge/0.1.0")).toEqual({
      channel_version: "3.0.0/grokbot-wechat-bridge-0.1.0",
      bot_agent: "GrokBotWechatBridge/0.1.0",
    });
    expect(sanitizeBotAgent("not a token")).toBe("GrokBotWechatBridge/0.1.0");
    expect(sanitizeBotAgent("DemoBot/1.2 (lab)")).toBe("DemoBot/1.2 (lab)");
  });
});
