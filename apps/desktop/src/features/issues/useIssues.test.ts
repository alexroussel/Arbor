import { describe, expect, it } from "vitest";
import { branchNameForIssue, issueKeyOfBranch, issueRef } from "./useIssues";

describe("issues and branches", () => {
  it("names a branch after an issue", () => {
    expect(branchNameForIssue("28", "Tasks edited offline are lost")).toBe(
      "feature/28-tasks-edited-offline-are-lost",
    );
    expect(
      branchNameForIssue(
        "7",
        "Crash: \u00abNa\u00efve\u00bb r\u00e9sum\u00e9!! on Windows 11, again and again",
      ),
    ).toBe("feature/7-crash-naive-resume-on-windows");
    expect(branchNameForIssue("9", "🔥🔥")).toBe("feature/9");
    expect(branchNameForIssue("3", "Fix it", "fix/")).toBe("fix/3-fix-it");
    const long = branchNameForIssue("1", "internationalization localization accessibility");
    expect(long.length).toBeLessThanOrEqual("feature/1-".length + 40);
  });

  it("finds the issue of a branch", () => {
    const links: [string, string][] = [["feature/sync", "28"]];
    expect(issueKeyOfBranch("feature/sync", links)).toBe("28");
    expect(issueKeyOfBranch("feature/33-reminders", links)).toBe("33");
    expect(issueKeyOfBranch("33-reminders", links)).toBe("33");
    expect(issueKeyOfBranch("release/0.3", links)).toBeNull();
    expect(issueKeyOfBranch("feature/v2-ui", links)).toBeNull();
    expect(issueKeyOfBranch("feature/ORC-12-sync", links)).toBeNull();
  });

  it("finds the Jira issue of a branch", () => {
    expect(issueKeyOfBranch("feature/ORC-12-sync", [], true)).toBe("ORC-12");
    expect(issueKeyOfBranch("ORC_2-7", [], true)).toBe("ORC_2-7");
    expect(issueKeyOfBranch("feature/orc-12-sync", [], true)).toBeNull();
    expect(issueKeyOfBranch("feature/33-reminders", [], true)).toBeNull();
    expect(branchNameForIssue("ORC-12", "Sync")).toBe("feature/ORC-12-sync");
    // Links follow the tracker in use.
    const links: [string, string][] = [
      ["feature/sync", "28"],
      ["feature/plan", "ORC-3"],
    ];
    expect(issueKeyOfBranch("feature/sync", links, true)).toBeNull();
    expect(issueKeyOfBranch("feature/plan", links, true)).toBe("ORC-3");
    expect(issueKeyOfBranch("feature/plan", links)).toBeNull();
  });

  it("refers to issues the way their tracker does", () => {
    expect(issueRef("28")).toBe("#28");
    expect(issueRef("ORC-12")).toBe("ORC-12");
  });
});
