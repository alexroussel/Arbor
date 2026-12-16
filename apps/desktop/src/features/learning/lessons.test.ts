import { beforeEach, describe, expect, it } from "vitest";
import { useUi } from "../../app/store";
import { DIAGRAMS } from "./diagrams";
import { CONCEPTS, command, explain, learn, shellWord, useLesson } from "./lessons";

const sha = "0123456789abcdef0123456789abcdef01234567";

describe("equivalent git commands", () => {
  it("quotes only what a shell would read", () => {
    expect(shellWord("feature/due-dates")).toBe("feature/due-dates");
    expect(shellWord("fix: it's done")).toBe(`'fix: it'\\''s done'`);
    expect(shellWord("$(rm -rf ~)")).toBe("'$(rm -rf ~)'");
  });

  it("matches what Arbor runs for each operation", () => {
    expect(command.commit("Add tags", false)).toBe("git commit -m 'Add tags'");
    expect(command.commit("Add tags", true)).toBe("git commit --amend -m 'Add tags'");
    expect(command.branch("feature/x", null, true)).toBe("git switch -c feature/x");
    expect(command.branch("feature/x", sha, false)).toBe("git branch feature/x 0123456");
    expect(command.checkout("origin/feature/x", "remote")).toBe(
      "git switch --track origin/feature/x",
    );
    expect(command.checkout(sha, "detached")).toBe("git switch --detach 0123456");
    expect(command.merge("feature/x", "auto")).toBe("git merge feature/x");
    expect(command.merge("feature/x", "squash")).toBe("git merge --squash feature/x");
    expect(command.rebase("main", true)).toBe("git rebase -i main");
    expect(command.cherryPick([sha, sha])).toBe("git cherry-pick 0123456 0123456");
    expect(command.revert(sha, 1)).toBe("git revert -m 1 0123456");
    expect(command.reset(sha, "hard")).toBe("git reset --hard 0123456");
    expect(command.stash("WIP")).toBe("git stash push --include-untracked -m WIP");
    expect(command.stashApply(2, true)).toBe("git stash pop stash@{2}");
    expect(command.fetch(null)).toBe("git fetch --tags --prune --all");
    expect(command.pull("rebase")).toBe("git pull --rebase --autostash");
    expect(command.push({ branch: "main" })).toBe("git push");
    expect(command.push({ branch: "x", remote: "origin", setUpstream: true })).toBe(
      "git push -u origin x",
    );
    expect(command.push({ branch: "x", remote: "up", to: "y", force: true })).toBe(
      "git push --force-with-lease up x:y",
    );
    expect(command.tag("v1", sha, "First")).toBe("git tag -a v1 -m First 0123456");
  });
});

describe("lessons", () => {
  beforeEach(() => useLesson.setState({ lesson: null }));

  it("show after an operation only in learning mode, on request always", () => {
    useUi.setState({ learningMode: false });
    learn("merge", "git merge x");
    expect(useLesson.getState().lesson).toBeNull();
    explain("rebase");
    expect(useLesson.getState().lesson).toEqual({
      concept: "rebase",
      command: "git rebase <branch>",
    });
    useUi.setState({ learningMode: true });
    learn("merge", "git merge x");
    expect(useLesson.getState().lesson).toEqual({ concept: "merge", command: "git merge x" });
  });

  it("each have a consistent diagram", () => {
    for (const concept of CONCEPTS) {
      for (const scene of [DIAGRAMS[concept].before, DIAGRAMS[concept].after]) {
        const ids = new Set(scene.nodes.map((n) => n.id));
        expect(ids.size, concept).toBe(scene.nodes.length);
        for (const n of scene.nodes) for (const p of n.parents) expect(ids, concept).toContain(p);
        for (const l of scene.labels) expect(ids, `${concept} ${l.text}`).toContain(l.at);
        if (scene.wip) expect(ids, concept).toContain(scene.wip);
      }
    }
  });
});
