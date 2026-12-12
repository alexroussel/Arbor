import { describe, expect, it } from "vitest";
import { readCommitMessage } from "./commitMessage";

describe("readCommitMessage", () => {
  it("splits summary and body", () => {
    expect(readCommitMessage("feat(ui): add x\n\nBecause y.\nAnd z.")).toEqual({
      summary: "feat(ui): add x",
      description: "Because y.\nAnd z.",
    });
  });

  it("drops reasoning, fences, labels and quotes", () => {
    expect(
      readCommitMessage('<think>hmm</think>\n```\nCommit message: "fix: keep focus"\n```'),
    ).toEqual({ summary: "fix: keep focus", description: "" });
    expect(readCommitMessage("**Add tests**").summary).toBe("Add tests");
  });

  it("shows nothing while the model is still thinking", () => {
    expect(readCommitMessage("<think>the user changed")).toEqual({ summary: "", description: "" });
    expect(readCommitMessage("feat: a")).toEqual({ summary: "feat: a", description: "" });
  });
});
