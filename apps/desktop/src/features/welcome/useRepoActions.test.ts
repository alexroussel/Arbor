import { describe, expect, it } from "vitest";
import { joinPath, repoNameFromUrl } from "./useRepoActions";

describe("path helpers", () => {
  it("derives folder names from clone URLs", () => {
    expect(repoNameFromUrl("https://example.com/owner/my-repo.git")).toBe("my-repo");
    expect(repoNameFromUrl("git@example.com:owner/tool.git")).toBe("tool");
    expect(repoNameFromUrl("https://example.com/owner/app/")).toBe("app");
    expect(repoNameFromUrl("")).toBe("");
  });

  it("joins with the parent's separator", () => {
    expect(joinPath("C:\\code", "x")).toBe("C:\\code\\x");
    expect(joinPath("/home/me/code/", "x")).toBe("/home/me/code/x");
  });
});
