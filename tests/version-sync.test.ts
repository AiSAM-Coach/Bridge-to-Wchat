import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { BRIDGE_VERSION, DEFAULT_BOT_AGENT, DEFAULT_CHANNEL_VERSION } from "../src/ilink/headers.js";

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

describe("bridge version has one owner", () => {
  it("BRIDGE_VERSION is package.json's version", () => {
    const { version } = JSON.parse(read("package.json")) as { version: string };
    expect(BRIDGE_VERSION).toBe(version);
  });

  it.each([".env.example", "README.md", "README.zh-CN.md"])(
    "%s quotes the current default channel version and bot agent",
    (path) => {
      const text = read(path);
      const stale = [...text.matchAll(/(?:grokbot-wechat-bridge-|GrokBotWechatBridge\/)\d+\.\d+\.\d+/g)]
        .map((match) => match[0])
        .filter((token) => !DEFAULT_CHANNEL_VERSION.endsWith(token) && token !== DEFAULT_BOT_AGENT);
      expect(stale, `${path} quotes an old version. Update it to ${DEFAULT_CHANNEL_VERSION} / ${DEFAULT_BOT_AGENT}.`).toEqual([]);
    },
  );
});
