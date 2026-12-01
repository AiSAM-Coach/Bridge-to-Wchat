import { describe, expect, it } from "vitest";

import { AccessGuard, SlidingWindowRateLimiter, tokensMatch } from "../src/security/guard.js";

describe("access guard", () => {
  it("defaults to the bound owner and fails closed without one", () => {
    expect(new AccessGuard([], "owner-1").isAllowed("owner-1")).toBe(true);
    expect(new AccessGuard([], "owner-1").isAllowed("someone-else")).toBe(false);
    expect(new AccessGuard([], "owner-1").mode).toBe("binder");
    expect(new AccessGuard([], undefined).isAllowed("owner-1")).toBe(false);
    expect(new AccessGuard([], undefined).mode).toBe("closed");
  });

  it("uses an explicit allowlist without implicitly adding the owner", () => {
    const guard = new AccessGuard(["alice", "bob"], "owner-1");
    expect(guard.mode).toBe("explicit");
    expect(guard.isAllowed("alice")).toBe(true);
    expect(guard.isAllowed("owner-1")).toBe(false);
    expect(guard.isAllowed("carol")).toBe(false);
    expect(guard.isAllowed("  ")).toBe(false);
  });

  it("enforces a sliding window", () => {
    let now = 1_000;
    const limiter = new SlidingWindowRateLimiter(2, 1_000, () => now);
    expect(limiter.allow("user")).toBe(true);
    expect(limiter.allow("user")).toBe(true);
    expect(limiter.allow("user")).toBe(false);
    expect(limiter.allow("other")).toBe(true);
    now = 1_999;
    expect(limiter.allow("user")).toBe(false);
    now = 2_001;
    expect(limiter.allow("user")).toBe(true);
  });

  it("compares secrets of different lengths without throwing", () => {
    expect(tokensMatch("bridge-token-value", "bridge-token-value")).toBe(true);
    expect(tokensMatch("short", "bridge-token-value")).toBe(false);
    expect(tokensMatch("bridge-token-value-extra", "bridge-token-value")).toBe(false);
    expect(tokensMatch("bridge-token-valuE", "bridge-token-value")).toBe(false);
    expect(tokensMatch(undefined, "bridge-token-value")).toBe(false);
    expect(tokensMatch("bridge-token-value", "")).toBe(false);
  });
});
