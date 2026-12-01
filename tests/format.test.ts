import { describe, expect, it } from "vitest";

import { markdownToPlainText, splitPlainText } from "../src/utils/format.js";

function loneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

describe("WeChat text formatting", () => {
  it("strips Markdown while keeping link targets and code contents", () => {
    const source = [
      "# Hello",
      "",
      "This is **bold** and *italic* and __also__ and _too_.",
      "",
      "See [the docs](https://example.com/docs) now.",
      "",
      "![shot](https://example.com/a.png)",
      "",
      "Use `npm run login` today.",
      "",
      "```ts",
      "const n = 1;",
      "```",
      "",
      "> quoted",
      "",
      "- first",
      "",
      "---",
    ].join("\n");

    expect(markdownToPlainText(source)).toBe(
      [
        "Hello",
        "",
        "This is bold and italic and also and too.",
        "",
        "See the docs (https://example.com/docs) now.",
        "",
        "shot (https://example.com/a.png)",
        "",
        "Use npm run login today.",
        "",
        "const n = 1;",
        "",
        "quoted",
        "",
        "- first",
      ].join("\n"),
    );
  });

  it("splits on paragraphs and sentences without breaking emoji", () => {
    const paragraph = `${"甲".repeat(100)}\n\n${"乙".repeat(100)}`;
    expect(splitPlainText(paragraph, 120)).toEqual(["甲".repeat(100), "乙".repeat(100)]);

    const sentence = `${"A".repeat(30)}. ${"B".repeat(30)}`;
    const sentenceChunks = splitPlainText(sentence, 40);
    expect(sentenceChunks[0]?.endsWith(".")).toBe(true);
    expect(sentenceChunks.join("")).toContain("B");

    const emoji = splitPlainText("a😀b", 2);
    expect(emoji).toEqual(["a😀", "b"]);
    expect(emoji.every((chunk) => !loneSurrogate(chunk))).toBe(true);

    const long = `${"字".repeat(4000)}`;
    const chunks = splitPlainText(long, 1800);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(Array.from(chunk).length).toBeLessThanOrEqual(1800);
      expect(loneSurrogate(chunk)).toBe(false);
    }
    expect(chunks.join("")).toBe(long);
  });
});
