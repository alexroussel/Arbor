import { describe, expect, it } from "vitest";
import { createMockBackend } from "./mock";

describe("mock backend", () => {
  it("lists recent repos with pinned first", async () => {
    const b = createMockBackend({ latencyMs: 0 });
    const res = await b.commands.listRecentRepos();
    expect(res.status).toBe("ok");
    if (res.status === "ok") expect(res.data[0]!.pinned).toBe(true);
  });

  it("opening a repo moves it to the top of recent", async () => {
    const b = createMockBackend({ latencyMs: 0 });
    await b.commands.setRecentRepoPinned("/home/demo/code/aurora-web", false);
    await b.commands.openRepository("/home/demo/code/tidepool");
    const res = await b.commands.listRecentRepos();
    if (res.status === "ok") expect(res.data[0]!.name).toBe("tidepool");
  });

  it("reports errors with codes", async () => {
    const b = createMockBackend({ latencyMs: 0 });
    const res = await b.commands.openRepository("/home/demo/archive/old-prototype");
    expect(res).toMatchObject({ status: "error", error: { code: "path_not_found" } });
  });

  it("streams clone progress and supports cancellation", async () => {
    const b = createMockBackend({ latencyMs: 4 });
    const kinds: string[] = [];
    await b.onOpEvent((e) => kinds.push(e.event.kind));
    const done = await b.commands.cloneRepository({
      opId: "1",
      url: "https://x/y.git",
      destination: "/tmp/y",
      depth: null,
    });
    expect(done.status).toBe("ok");
    expect(kinds[0]).toBe("start");
    expect(kinds).toContain("progress");
    expect(kinds.at(-1)).toBe("done");

    const pending = b.commands.cloneRepository({
      opId: "2",
      url: "https://x/z.git",
      destination: "/tmp/z",
      depth: 1,
    });
    await b.commands.cancelOperation("2");
    expect(await pending).toMatchObject({ status: "error", error: { code: "cancelled" } });
  });
});
