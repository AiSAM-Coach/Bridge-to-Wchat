import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface BridgeState {
  version: 1;
  bot_token?: string;
  account_id?: string;
  owner_user_id?: string;
  base_url?: string;
  sync_cursor: string;
  context_tokens: Record<string, string>;
  recent_message_ids: string[];
}

export function emptyState(): BridgeState {
  return {
    version: 1,
    sync_cursor: "",
    context_tokens: {},
    recent_message_ids: [],
  };
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((item) => typeof item === "string");
}

export function normalizeState(input: unknown): BridgeState {
  const base = emptyState();
  if (!input || typeof input !== "object") return base;
  const record = input as Partial<BridgeState>;
  return {
    version: 1,
    ...(typeof record.bot_token === "string" && record.bot_token ? { bot_token: record.bot_token } : {}),
    ...(typeof record.account_id === "string" && record.account_id ? { account_id: record.account_id } : {}),
    ...(typeof record.owner_user_id === "string" && record.owner_user_id
      ? { owner_user_id: record.owner_user_id }
      : {}),
    ...(typeof record.base_url === "string" && record.base_url ? { base_url: record.base_url } : {}),
    sync_cursor: typeof record.sync_cursor === "string" ? record.sync_cursor : "",
    context_tokens: isStringRecord(record.context_tokens) ? { ...record.context_tokens } : {},
    recent_message_ids: Array.isArray(record.recent_message_ids)
      ? record.recent_message_ids.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [],
  };
}

export interface StateStore {
  load(): Promise<BridgeState>;
  update(mutator: (state: BridgeState) => void): Promise<BridgeState>;
}

export class FileStateStore implements StateStore {
  private queue: Promise<void> = Promise.resolve();
  private cache?: BridgeState;

  constructor(private readonly path: string) {}

  async load(): Promise<BridgeState> {
    if (!this.cache) this.cache = await this.read();
    return structuredClone(this.cache);
  }

  async update(mutator: (state: BridgeState) => void): Promise<BridgeState> {
    const run = this.queue.then(async () => {
      const current = this.cache ?? (await this.read());
      mutator(current);
      const normalized = normalizeState(current);
      await this.write(normalized);
      this.cache = normalized;
      return structuredClone(normalized);
    });
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async read(): Promise<BridgeState> {
    try {
      const raw = await readFile(this.path, "utf8");
      return normalizeState(JSON.parse(raw) as unknown);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return emptyState();
      throw new Error(`Cannot read state file (${code ?? "invalid JSON"})`);
    }
  }

  private async write(state: BridgeState): Promise<void> {
    const dir = dirname(this.path);
    await mkdir(dir, { recursive: true });
    if (dir && dir !== "." && dir !== "/") {
      await chmod(dir, 0o700).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "EPERM" && err.code !== "EROFS") throw err;
      });
    }
    const tmp = `${this.path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    try {
      await writeFile(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, this.path);
      await chmod(this.path, 0o600);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
  }
}

export class MemoryStateStore implements StateStore {
  state: BridgeState;
  saves = 0;

  constructor(initial?: Partial<BridgeState>) {
    this.state = normalizeState({ ...emptyState(), ...initial });
  }

  async load(): Promise<BridgeState> {
    return structuredClone(this.state);
  }

  async update(mutator: (state: BridgeState) => void): Promise<BridgeState> {
    mutator(this.state);
    this.state = normalizeState(this.state);
    this.saves += 1;
    return structuredClone(this.state);
  }
}

/** Latest context_token per WeChat user. Insertion order is oldest to newest. */
export class ContextTokenStore {
  private readonly map = new Map<string, string>();

  constructor(
    initial: Record<string, string> = {},
    private readonly capacity = 200,
  ) {
    for (const [userId, token] of Object.entries(initial)) this.set(userId, token);
  }

  get(userId: string): string | undefined {
    return this.map.get(userId);
  }

  set(userId: string, token: string): void {
    if (!userId || !token) return;
    if (this.map.has(userId)) this.map.delete(userId);
    this.map.set(userId, token);
    while (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  toRecord(): Record<string, string> {
    return Object.fromEntries(this.map);
  }
}
