import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Binder-only when `allowedUserIds` is empty: only `ownerUserId` is permitted.
 * An explicit list does not implicitly include the owner.
 * Fail closed when the list is empty and the owner id is unknown.
 */
export class AccessGuard {
  constructor(
    private readonly allowedUserIds: readonly string[],
    private readonly ownerUserId: string | undefined,
  ) {}

  isAllowed(userId: string | undefined): boolean {
    const id = userId?.trim() ?? "";
    if (!id) return false;
    if (this.allowedUserIds.length > 0) return this.allowedUserIds.includes(id);
    if (!this.ownerUserId) return false;
    return id === this.ownerUserId;
  }

  get mode(): "explicit" | "binder" | "closed" {
    if (this.allowedUserIds.length > 0) return "explicit";
    if (this.ownerUserId) return "binder";
    return "closed";
  }
}

export class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  allow(key: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((ts) => t - ts < this.windowMs);
    if (this.max <= 0 || recent.length >= this.max) {
      if (recent.length === 0) this.hits.delete(key);
      else this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(key, recent);
    return true;
  }
}

/**
 * Compare two secrets without throwing on length mismatch.
 * Both values are hashed to a fixed length, then compared with timingSafeEqual.
 */
export function tokensMatch(provided: string | undefined, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const left = createHash("sha256").update(provided, "utf8").digest();
  const right = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(left, right);
}

export function readBearerToken(authorization: string | undefined): string | undefined {
  if (!authorization) return undefined;
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  return match?.[1];
}
