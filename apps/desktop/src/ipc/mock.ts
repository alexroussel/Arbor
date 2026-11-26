/**
 * In-browser fake backend, used when the app runs outside Tauri (`pnpm dev:mock`),
 * for visual regression tests and README media. It implements the exact `Commands`
 * type generated from Rust, so any drift is a compile error.
 */
import type { Backend, Commands, OpEventListener, RecentRepo, RepoInfo, Result } from "./types";
import recentFixture from "./fixtures/recent-repos.json";

const ok = <T>(data: T): Result<T, never> => ({ status: "ok", data });
const err = (code: string, message: string) =>
  ({ status: "error", error: { code, message } }) as const;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nameOf = (path: string) =>
  path
    .replace(/[/\\]+$/, "")
    .split(/[/\\]/)
    .pop() ?? path;

export function createMockBackend(options: { latencyMs?: number; gitMissing?: boolean } = {}) {
  const latency = options.latencyMs ?? 180;
  const listeners = new Set<OpEventListener>();
  const cancelled = new Set<string>();
  const now = Date.now();
  let recent: RecentRepo[] = recentFixture.map(({ lastOpenedAgoMin, ...r }) => ({
    ...r,
    lastOpened: now - lastOpenedAgoMin * 60_000,
  }));

  const emit = (opId: string, event: Parameters<OpEventListener>[0]["event"]) =>
    listeners.forEach((l) => l({ opId, event }));

  const remember = (info: RepoInfo) => {
    recent = recent.filter((r) => r.path !== info.path);
    recent.unshift({
      path: info.path,
      name: info.name,
      lastOpened: Date.now(),
      pinned: false,
      exists: true,
    });
  };

  const repoInfo = (path: string): RepoInfo => ({
    path,
    name: nameOf(path),
    headBranch: "main",
    isBare: false,
  });

  const commands: Commands = {
    async gitInfo() {
      await delay(latency / 3);
      return options.gitMissing
        ? { version: null, minimum: "2.40.0", supported: false, program: "git" }
        : { version: "2.52.0", minimum: "2.40.0", supported: true, program: "git" };
    },
    async listRecentRepos() {
      await delay(latency);
      const sorted = [...recent].sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || b.lastOpened - a.lastOpened,
      );
      return ok(sorted);
    },
    async removeRecentRepo(path) {
      const before = recent.length;
      recent = recent.filter((r) => r.path !== path);
      return ok(recent.length < before);
    },
    async setRecentRepoPinned(path, pinned) {
      recent = recent.map((r) => (r.path === path ? { ...r, pinned } : r));
      return ok(null);
    },
    async openRepository(path) {
      await delay(latency);
      const known = recent.find((r) => r.path === path);
      if (known && !known.exists) return err("path_not_found", `path does not exist: ${path}`);
      if (/not-a-repo/.test(path)) return err("not_a_repository", `not a git repository: ${path}`);
      const info = repoInfo(path);
      remember(info);
      return ok(info);
    },
    async initRepository(request) {
      await delay(latency);
      const info = { ...repoInfo(request.path), headBranch: request.initialBranch ?? "main" };
      remember(info);
      return ok(info);
    },
    async cloneRepository(request) {
      const { opId } = request;
      emit(opId, { kind: "start", label: `clone ${request.url}` });
      const phases = [
        "Counting objects",
        "Compressing objects",
        "Receiving objects",
        "Resolving deltas",
      ];
      for (const phase of phases) {
        for (let p = 0; p <= 100; p += 20) {
          await delay(latency / 4);
          if (cancelled.delete(opId)) {
            emit(opId, { kind: "error", code: "cancelled", message: "operation cancelled" });
            return err("cancelled", "operation cancelled");
          }
          emit(opId, { kind: "progress", phase, percent: p, line: `${phase}: ${p}%` });
        }
      }
      const info = repoInfo(request.destination);
      remember(info);
      emit(opId, { kind: "done" });
      return ok(info);
    },
    async cancelOperation(opId) {
      cancelled.add(opId);
      return true;
    },
    async pickFolder() {
      await delay(latency / 2);
      return "/home/demo/code/picked-folder";
    },
  };

  const backend: Backend = {
    commands,
    isMock: true,
    async onOpEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return backend;
}
