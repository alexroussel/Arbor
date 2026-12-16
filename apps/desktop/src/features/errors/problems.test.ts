import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { getBackend, IpcFailure, type Problem } from "../../ipc";
import { useUi } from "../../app/store";
import { useToasts } from "../../components/Toaster";
import { fixFor, problemFix, problemMessage } from "./problems";

const t = i18n.t.bind(i18n);

const ALL: Problem[] = [
  { kind: "localChangesOverwritten", files: ["a.txt"] },
  { kind: "untrackedOverwritten", files: ["new.txt"] },
  { kind: "indexLocked" },
  { kind: "unmergedFiles" },
  { kind: "identityUnknown" },
  { kind: "branchExists", branch: "feature" },
  { kind: "detachedHead" },
  { kind: "nothingToCommit" },
  { kind: "hostKeyFailed" },
  { kind: "networkUnreachable", host: "git.example.com" },
  { kind: "networkUnreachable", host: null },
  { kind: "repositoryNotFound" },
  { kind: "lfsMissing" },
  { kind: "dubiousOwnership", path: "D:/shared/repo" },
  { kind: "pathspecNoMatch", pathspec: "missing.txt" },
];

describe("problem messages", () => {
  beforeEach(() => void i18n.changeLanguage("en"));

  it("has a real sentence for every problem, in both languages", async () => {
    for (const lang of ["en", "fr"]) {
      await i18n.changeLanguage(lang);
      for (const p of ALL) {
        const text = problemMessage(t, p);
        expect(text, `${lang} ${p.kind}`).not.toMatch(/problems\.|\{\{/);
        expect(text.length, `${lang} ${p.kind}`).toBeGreaterThan(20);
      }
    }
  });

  it("names the files, the branch and the host", () => {
    expect(
      problemMessage(t, {
        kind: "localChangesOverwritten",
        files: ["a", "b", "c", "d", "e"],
      }),
    ).toContain("a, b, c and 2 more");
    expect(problemMessage(t, { kind: "branchExists", branch: "feature" })).toContain("feature");
    expect(problemMessage(t, { kind: "networkUnreachable", host: "gitlab.internal" })).toContain(
      "gitlab.internal",
    );
  });
});

describe("fixes", () => {
  beforeEach(() => {
    useToasts.setState({ toasts: [] });
    useUi.setState({ onboarded: true });
  });

  it("offers a fix only where a safe one exists", () => {
    const fixable = ALL.filter((p) => problemFix(p, "/r")).map((p) => p.kind);
    expect(fixable).toEqual([
      "localChangesOverwritten",
      "untrackedOverwritten",
      "indexLocked",
      "identityUnknown",
      "lfsMissing",
      "dubiousOwnership",
    ]);
    // Repository fixes need a repository.
    expect(problemFix({ kind: "indexLocked" }, null)).toBeUndefined();
  });

  it("stashes everything, untracked files included, before the retry", async () => {
    const commands = (await getBackend()).commands;
    const push = vi.spyOn(commands, "stashPush");
    problemFix({ kind: "untrackedOverwritten", files: ["x"] }, "/r")?.run();
    await vi.waitFor(() => expect(useToasts.getState().toasts.at(-1)?.kind).toBe("success"));
    expect(push).toHaveBeenCalledWith("/r", "Saved before an operation", true);
  });

  it("removes the lock, trusts the folder and reopens the setup for the identity", async () => {
    const commands = (await getBackend()).commands;
    const unlock = vi.spyOn(commands, "removeIndexLock");
    const trust = vi.spyOn(commands, "trustDirectory");
    problemFix({ kind: "indexLocked" }, "/r")?.run();
    problemFix({ kind: "dubiousOwnership", path: "D:/shared" }, "/r")?.run();
    await vi.waitFor(() => expect(useToasts.getState().toasts).toHaveLength(2));
    expect(unlock).toHaveBeenCalledWith("/r");
    expect(trust).toHaveBeenCalledWith("D:/shared");
    problemFix({ kind: "identityUnknown" }, null)?.run();
    expect(useUi.getState().onboarded).toBe(false);
  });

  it("reads the problem off an IPC failure", () => {
    expect(fixFor(new Error("x"))).toBeUndefined();
    expect(fixFor(new IpcFailure("git_failed", "x"))).toBeUndefined();
    expect(fixFor(new IpcFailure("git_failed", "x", { kind: "lfsMissing" }))?.label).toBe(
      "Get Git LFS",
    );
  });
});
