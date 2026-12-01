import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { FileStateStore } from "../src/state.js";

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("state file", () => {
  it("round-trips session fields and keeps the file private", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wechat-state-"));
    dirs.push(dir);
    const path = join(dir, "nested", "state.json");
    const store = new FileStateStore(path);
    await store.update((state) => {
      state.bot_token = "token-value";
      state.account_id = "bot";
      state.owner_user_id = "owner";
      state.base_url = "https://ilink.test";
      state.sync_cursor = "cursor";
      state.context_tokens = { owner: "ctx" };
      state.recent_message_ids = ["m1"];
    });

    const loaded = await new FileStateStore(path).load();
    expect(loaded.bot_token).toBe("token-value");
    expect(loaded.sync_cursor).toBe("cursor");
    expect(loaded.context_tokens).toEqual({ owner: "ctx" });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(dir, "nested"))).mode & 0o777).toBe(0o700);
  });
});
