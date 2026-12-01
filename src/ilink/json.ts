const LOSSLESS_ID_FIELDS = new Set(["message_id", "msg_id", "svr_id"]);

/**
 * Quote uint64 id fields before JSON.parse so values above 2^53-1 stay exact.
 * Scanning skips text inside JSON strings.
 */
export function parseIlinkJson<T>(rawText: string): T {
  if (!rawText.trim()) {
    throw new Error("iLink API returned an empty response body");
  }

  let output = "";
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] !== '"') {
      output += rawText[index] ?? "";
      index += 1;
      continue;
    }

    const stringStart = index;
    index += 1;
    let escaped = false;
    while (index < rawText.length) {
      const char = rawText[index] ?? "";
      index += 1;
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        break;
      }
    }
    const stringToken = rawText.slice(stringStart, index);
    output += stringToken;

    let cursor = index;
    while (cursor < rawText.length && /\s/.test(rawText[cursor] ?? "")) cursor += 1;
    if (rawText[cursor] !== ":") continue;

    let key: unknown;
    try {
      key = JSON.parse(stringToken) as unknown;
    } catch {
      continue;
    }
    if (typeof key !== "string" || !LOSSLESS_ID_FIELDS.has(key)) continue;

    output += rawText.slice(index, cursor + 1);
    cursor += 1;
    while (cursor < rawText.length && /\s/.test(rawText[cursor] ?? "")) {
      output += rawText[cursor] ?? "";
      cursor += 1;
    }

    const numberStart = cursor;
    if (rawText[cursor] === "-") cursor += 1;
    while (cursor < rawText.length && /\d/.test(rawText[cursor] ?? "")) cursor += 1;
    const numberText = rawText.slice(numberStart, cursor);
    if (/^-?\d+$/.test(numberText)) {
      output += `"${numberText}"`;
      index = cursor;
    } else {
      index = numberStart;
    }
  }

  return JSON.parse(output) as T;
}
