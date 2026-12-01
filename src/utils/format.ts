const FENCE_RE = /```([^\n`]*)\n([\s\S]*?)```/g;
const UNCLOSED_FENCE_RE = /```[^\n`]*\n([\s\S]*)$/;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const IMAGE_RE = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const LINK_RE = /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

/**
 * Turn model Markdown into readable WeChat plain text.
 * Code contents are kept. Fences, emphasis markers, and heading marks are removed.
 * `[label](url)` becomes `label (url)`.
 */
export function markdownToPlainText(input: string): string {
  let text = input.replace(/\r\n?/g, "\n");
  const fences: string[] = [];
  text = text.replace(FENCE_RE, (_match, _lang: string, code: string) => {
    const token = `\u0000FENCE${fences.length}\u0000`;
    fences.push(code.replace(/\n$/, ""));
    return token;
  });
  text = text.replace(UNCLOSED_FENCE_RE, (_match, code: string) => {
    const token = `\u0000FENCE${fences.length}\u0000`;
    fences.push(code.replace(/\n$/, ""));
    return token;
  });

  const codes: string[] = [];
  text = text.replace(INLINE_CODE_RE, (_match, code: string) => {
    const token = `\u0000CODE${codes.length}\u0000`;
    codes.push(code);
    return token;
  });

  text = text.replace(IMAGE_RE, (_match, alt: string, url: string) => (alt.trim() ? `${alt.trim()} (${url})` : url));
  text = text.replace(LINK_RE, (_match, label: string, url: string) => `${label.trim()} (${url})`);

  text = text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return "";
      let next = line.replace(/^\s{0,3}#{1,6}\s+/, "");
      while (/^\s{0,3}>\s?/.test(next)) next = next.replace(/^\s{0,3}>\s?/, "");
      next = next.replace(/^(\s*)[*+-]\s+/, "$1- ");
      return next;
    })
    .join("\n");

  text = text.replace(/\*\*/g, "").replace(/__/g, "").replace(/~~/g, "");
  text = text
    .split("\n")
    .map((line) =>
      line
        .replace(/(^|[\s(])\*(\S(?:[^*\n]*\S)?)\*(?=$|[\s).,!?:;])/g, "$1$2")
        .replace(/(^|[\s(])_(\S(?:[^_\n]*\S)?)_(?=$|[\s).,!?:;])/g, "$1$2"),
    )
    .join("\n");

  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_match, index: string) => codes[Number(index)] ?? "");
  text = text.replace(/\u0000FENCE(\d+)\u0000/g, (_match, index: string) => fences[Number(index)] ?? "");
  text = text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
  return text.trim();
}

const SENTENCE_END = new Set([".", "!", "?", "。", "！", "？", ";", "；"]);

/**
 * Split on paragraph, then sentence, then whitespace. The cut is on Unicode
 * code points, so a surrogate pair (emoji) is never divided. Each chunk is
 * at most `maxChars` code points. Default 1800.
 */
export function splitPlainText(input: string, maxChars = 1800): string[] {
  const normalized = input.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];
  const chars = Array.from(normalized);
  if (maxChars < 1) throw new Error("maxChars must be positive");
  if (chars.length <= maxChars) return [normalized];

  const chunks: string[] = [];
  let start = 0;
  while (start < chars.length) {
    if (chars.length - start <= maxChars) {
      const tail = chars.slice(start).join("").trim();
      if (tail) chunks.push(tail);
      break;
    }
    const windowEnd = start + maxChars;
    const minBoundary = start + Math.floor(maxChars * 0.4);
    const splitAt = findSplit(chars, start, windowEnd, minBoundary);
    const piece = chars.slice(start, splitAt).join("").trim();
    if (piece) chunks.push(piece);
    start = splitAt;
    while (start < chars.length && /\s/.test(chars[start] ?? "")) start += 1;
    if (splitAt === start && piece.length === 0) start += 1;
  }
  return chunks;
}

function findSplit(chars: string[], start: number, windowEnd: number, minBoundary: number): number {
  const paragraph = scanBack(windowEnd, minBoundary, (index) => {
    return chars[index - 1] === "\n" && chars[index - 2] === "\n";
  });
  if (paragraph > start) return paragraph;

  const sentence = scanBack(windowEnd, minBoundary, (index) => {
    return SENTENCE_END.has(chars[index - 1] ?? "");
  });
  if (sentence > start) return sentence;

  const whitespace = scanBack(windowEnd, minBoundary, (index) => {
    const ch = chars[index - 1] ?? "";
    return ch === "\n" || ch === " " || ch === "\t";
  });
  if (whitespace > start) return whitespace;
  return windowEnd;
}

function scanBack(from: number, minBoundary: number, match: (index: number) => boolean): number {
  for (let index = from; index > minBoundary; index -= 1) {
    if (match(index)) return index;
  }
  return -1;
}

export function prepareWechatText(markdown: string, maxChars = 1800): string[] {
  return splitPlainText(markdownToPlainText(markdown), maxChars);
}
