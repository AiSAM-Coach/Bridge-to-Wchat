import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const LOGGER = "logger.ts";

function sourceFiles(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts") ? [path] : [];
  });
}

function violations(pattern: RegExp, fix: string): string[] {
  return sourceFiles().flatMap((path) => {
    const file = relative(SRC, path).split(sep).join("/");
    if (file === LOGGER) return [];
    return readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, index) => (pattern.test(line) ? [`src/${file}:${index + 1} ${fix}`] : []));
  });
}

describe("error output goes through src/logger.ts", () => {
  it("never writes with console.*, which skips redactSecrets", () => {
    expect(violations(/\bconsole\./, "use createLogger(scope) from src/logger.ts, which redacts Bearer tokens and secrets")).toEqual([]);
  });

  it("never reads err.message by hand", () => {
    expect(violations(/instanceof Error \?/, "use errorMessage(err, fallback) from src/logger.ts")).toEqual([]);
  });
});
