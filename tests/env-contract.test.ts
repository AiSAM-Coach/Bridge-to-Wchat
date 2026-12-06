import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SRC = join(ROOT, "src");
const REQUIRED = {
  GROKBOT_WEBHOOK_URL: "https://example.com/hook",
  GROKBOT_WEBHOOK_SECRET: "secret",
  BRIDGE_TOKEN: "token",
};

function sourceText(dir = SRC): string {
  return readdirSync(dir, { withFileTypes: true })
    .map((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return sourceText(path);
      return entry.name.endsWith(".ts") ? readFileSync(path, "utf8") : "";
    })
    .join("\n");
}

function envVarsReadBySource(): Set<string> {
  const text = sourceText();
  const names = [...text.matchAll(/\benv\.([A-Z][A-Z0-9_]+)/g), ...text.matchAll(/intEnv\(env, "([A-Z][A-Z0-9_]+)"/g)];
  return new Set(names.map((match) => match[1] as string));
}

function envExample(): Map<string, string> {
  const text = readFileSync(join(ROOT, ".env.example"), "utf8");
  const entries = [...text.matchAll(/^#?\s*([A-Z][A-Z0-9_]+)=(.*)$/gm)];
  return new Map(entries.map((match) => [match[1] as string, (match[2] as string).trim()]));
}

describe(".env.example is the contract for src/", () => {
  it("lists every variable the source reads", () => {
    const documented = envExample();
    const missing = [...envVarsReadBySource()].filter((name) => !documented.has(name));
    expect(missing, `Add ${missing.join(", ")} to .env.example with a comment.`).toEqual([]);
  });

  it("lists no variable the source ignores", () => {
    const read = envVarsReadBySource();
    const stale = [...envExample().keys()].filter((name) => !read.has(name));
    expect(stale, `Remove ${stale.join(", ")} from .env.example or read it in src/config.ts.`).toEqual([]);
  });

  it("shows the same defaults the code uses", () => {
    const shown = Object.fromEntries([...envExample()].filter(([, value]) => value !== ""));
    const withExample = loadConfig({ ...shown, ...REQUIRED }, { requireRuntime: true, envFile: false });
    const withDefaults = loadConfig({ ...REQUIRED }, { requireRuntime: true, envFile: false });
    expect(withExample, "A default in .env.example differs from src/config.ts. Change one to match.").toEqual(withDefaults);
  });
});
