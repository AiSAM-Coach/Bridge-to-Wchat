import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runQrLogin } from "../src/auth/login.js";
import { IlinkClient } from "../src/ilink/client.js";
import { DEFAULT_CHANNEL_VERSION } from "../src/ilink/headers.js";
import { silentLogger } from "../src/logger.js";
import { FileStateStore } from "../src/state.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("QR login", () => {
  it("walks pending, scanned, redirect host, then confirmed and saves the session", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wechat-bridge-"));
    dirs.push(dir);
    const statePath = join(dir, "state.json");
    const seen: string[] = [];
    let statusCalls = 0;
    const logs: string[] = [];

    const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      seen.push(`${init?.method ?? "GET"} ${url.host}${url.pathname}`);
      if (url.pathname.endsWith("/get_bot_qrcode")) {
        expect(url.searchParams.get("bot_type")).toBe("3");
        const headers = init?.headers as Record<string, string>;
        expect(headers.Authorization).toBeUndefined();
        expect(JSON.parse(String(init?.body))).toEqual({ local_token_list: [] });
        return Response.json({ qrcode: "qr-1", qrcode_img_content: "https://qr.example/bind" });
      }
      statusCalls += 1;
      if (statusCalls === 1) return Response.json({ status: "wait" });
      if (statusCalls === 2) return Response.json({ status: "scaned" });
      if (statusCalls === 3) {
        expect(url.host).toBe("ilink.test");
        return Response.json({ status: "scaned_but_redirect", redirect_host: "ilink-idc.example.test" });
      }
      expect(url.host).toBe("ilink-idc.example.test");
      return Response.json({
        status: "confirmed",
        bot_token: "test-bot-token",
        ilink_bot_id: "bot-account",
        ilink_user_id: "owner-user",
        baseurl: "https://ilink-idc.example.test",
      });
    });

    const displayed: string[] = [];
    const client = new IlinkClient({
      baseUrl: "https://ilink.test",
      channelVersion: DEFAULT_CHANNEL_VERSION,
      fetchImpl: fetchImpl as typeof fetch,
      randomBytes: () => Buffer.from([0, 0, 0, 1]),
    });
    const store = new FileStateStore(statePath);
    const result = await runQrLogin({
      client,
      state: store,
      timeoutMs: 10_000,
      sleep: async () => {},
      displayQr: (content) => {
        displayed.push(content);
      },
      log: {
        ...silentLogger,
        info(message: string) {
          logs.push(message);
        },
      },
    });

    expect(result.status).toBe("confirmed");
    expect(result.accountId).toBe("bot-account");
    expect(result.ownerUserId).toBe("owner-user");
    expect(result.baseUrl).toBe("https://ilink-idc.example.test");
    expect(displayed).toEqual(["https://qr.example/bind"]);
    expect(seen.filter((line) => line.includes("get_qrcode_status")).at(-1)).toContain("ilink-idc.example.test");

    const saved = JSON.parse(await readFile(statePath, "utf8")) as {
      bot_token: string;
      account_id: string;
      owner_user_id: string;
      base_url: string;
      sync_cursor: string;
    };
    expect(saved).toMatchObject({
      bot_token: "test-bot-token",
      account_id: "bot-account",
      owner_user_id: "owner-user",
      base_url: "https://ilink-idc.example.test",
      sync_cursor: "",
    });
    expect((await stat(statePath)).mode & 0o777).toBe(0o600);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect(logs.join("\n")).not.toContain("test-bot-token");
  });
});
