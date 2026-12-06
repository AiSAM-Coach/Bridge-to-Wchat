import { describe, expect, it } from "vitest";

import { ConfigError, loadConfig } from "../src/config.js";
import { DEFAULT_BOT_AGENT, DEFAULT_CHANNEL_VERSION } from "../src/ilink/headers.js";

function runtimeEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    GROKBOT_WEBHOOK_URL: "https://example.com/grokbot/wechat",
    GROKBOT_WEBHOOK_SECRET: "whsec-test",
    BRIDGE_TOKEN: "bridge-token-value",
    ...extra,
  };
}

describe("config", () => {
  it("loads runtime defaults and an empty allowlist", () => {
    const config = loadConfig(runtimeEnv(), { requireRuntime: true, envFile: false });
    expect(config.ilinkApiBaseUrl).toBe("https://ilinkai.weixin.qq.com");
    expect(config.channelVersion).toBe(DEFAULT_CHANNEL_VERSION);
    expect(config.botAgent).toBe(DEFAULT_BOT_AGENT);
    expect(config.webhookSecretHeader).toBe("X-Webhook-Secret");
    expect(config.bridgeHost).toBe("127.0.0.1");
    expect(config.bridgePort).toBe(8787);
    expect(config.allowedUserIds).toEqual([]);
    expect(config.messageChunkChars).toBe(1800);
  });

  it("parses an explicit allowlist and accepts a localhost webhook", () => {
    const config = loadConfig(
      runtimeEnv({
        ALLOWED_USER_IDS: " alice, bob, alice ",
        GROKBOT_WEBHOOK_URL: "http://127.0.0.1:9900/hook",
      }),
      { requireRuntime: true, envFile: false },
    );
    expect(config.allowedUserIds).toEqual(["alice", "bob"]);
    expect(config.webhookUrl).toBe("http://127.0.0.1:9900/hook");
  });

  it("rejects missing secrets and public http webhooks", () => {
    expect(() => loadConfig({}, { requireRuntime: true, envFile: false })).toThrow(ConfigError);
    expect(() =>
      loadConfig(runtimeEnv({ GROKBOT_WEBHOOK_URL: "http://example.com/hook" }), {
        requireRuntime: true,
        envFile: false,
      }),
    ).toThrow(/https/);
    expect(() => loadConfig(runtimeEnv({ BRIDGE_PORT: "0" }), { requireRuntime: true, envFile: false })).toThrow(
      /BRIDGE_PORT/,
    );
  });
});
