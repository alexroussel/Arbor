import { describe, expect, it } from "vitest";
import { flowBranch } from "./flow";

const cfg = {
  main: "main",
  develop: "develop",
  feature: "feature/",
  release: "release/",
  hotfix: "hotfix/",
  versionTag: "v",
};

describe("flowBranch", () => {
  it("recognises flow branches by prefix", () => {
    expect(flowBranch(cfg, "feature/login")).toEqual({ kind: "feature", name: "login" });
    expect(flowBranch(cfg, "release/1.2")).toEqual({ kind: "release", name: "1.2" });
    expect(flowBranch(cfg, "hotfix/1.2.1")).toEqual({ kind: "hotfix", name: "1.2.1" });
  });

  it("ignores other branches and missing settings", () => {
    expect(flowBranch(cfg, "feature/")).toBeNull();
    expect(flowBranch(cfg, "develop")).toBeNull();
    expect(flowBranch(null, "feature/login")).toBeNull();
  });
});
