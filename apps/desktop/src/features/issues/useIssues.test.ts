import { describe, expect, it } from "vitest";
import { branchNameForIssue, issueNumberOfBranch } from "./useIssues";

describe("issues and branches", () => {
  it("names a branch after an issue", () => {
    expect(branchNameForIssue(28, "Tasks edited offline are lost")).toBe(
      "feature/28-tasks-edited-offline-are-lost",
    );
    expect(
      branchNameForIssue(
        7,
        "Crash: \u00abNa\u00efve\u00bb r\u00e9sum\u00e9!! on Windows 11, again and again",
      ),
    ).toBe("feature/7-crash-naive-resume-on-windows");
    expect(branchNameForIssue(9, "🔥🔥")).toBe("feature/9");
    expect(branchNameForIssue(3, "Fix it", "fix/")).toBe("fix/3-fix-it");
    const long = branchNameForIssue(1, "internationalization localization accessibility");
    expect(long.length).toBeLessThanOrEqual("feature/1-".length + 40);
  });

  it("finds the issue of a branch", () => {
    const links: [string, number][] = [["feature/sync", 28]];
    expect(issueNumberOfBranch("feature/sync", links)).toBe(28);
    expect(issueNumberOfBranch("feature/33-reminders", links)).toBe(33);
    expect(issueNumberOfBranch("33-reminders", links)).toBe(33);
    expect(issueNumberOfBranch("release/0.3", links)).toBeNull();
    expect(issueNumberOfBranch("feature/v2-ui", links)).toBeNull();
  });
});
