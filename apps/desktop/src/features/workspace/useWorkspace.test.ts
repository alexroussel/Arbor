import { describe, expect, it } from "vitest";
import type { RepoSummary } from "../../ipc";
import { pullSkip, runPool } from "./useWorkspace";

const row = (extra: Partial<RepoSummary> = {}): RepoSummary => ({
  path: "/r",
  exists: true,
  branch: "main",
  detachedAt: null,
  upstream: "origin/main",
  ahead: 0,
  behind: 2,
  changes: 0,
  conflicts: 0,
  lastFetch: null,
  error: null,
  ...extra,
});

describe("pullSkip", () => {
  it("pulls a branch with an upstream, even with local changes", () => {
    expect(pullSkip(row())).toBeNull();
    expect(pullSkip(row({ changes: 3 }))).toBeNull();
  });
  it("skips missing, unreadable, detached, upstream-less and conflicted repositories", () => {
    expect(pullSkip(undefined)).toBe("missing");
    expect(pullSkip(row({ exists: false }))).toBe("missing");
    expect(pullSkip(row({ error: "boom" }))).toBe("missing");
    expect(pullSkip(row({ branch: null, detachedAt: "abc1234" }))).toBe("noUpstream");
    expect(pullSkip(row({ upstream: null }))).toBe("noUpstream");
    expect(pullSkip(row({ conflicts: 1 }))).toBe("conflicts");
  });
});

describe("runPool", () => {
  it("runs every item with at most `limit` at once", async () => {
    let active = 0;
    let peak = 0;
    const done: number[] = [];
    await runPool([1, 2, 3, 4, 5], 2, async (n) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5 * (6 - n)));
      done.push(n);
      active--;
    });
    expect(done.sort()).toEqual([1, 2, 3, 4, 5]);
    expect(peak).toBe(2);
  });
  it("does nothing for an empty list", async () => {
    await expect(runPool([], 3, () => Promise.reject(new Error("never")))).resolves.toBeUndefined();
  });
});
