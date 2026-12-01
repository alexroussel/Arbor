import { describe, expect, it } from "vitest";
import { commitUrl, webUrl } from "./remoteUrl";

describe("webUrl", () => {
  it("handles scp-like, ssh and https remotes", () => {
    expect(webUrl("git@github.com:acme/app.git")).toBe("https://github.com/acme/app");
    expect(webUrl("ssh://git@gitlab.example.com:2222/group/sub/app.git")).toBe(
      "https://gitlab.example.com/group/sub/app",
    );
    expect(webUrl("https://user@codeberg.org/acme/app.git/")).toBe("https://codeberg.org/acme/app");
    expect(webUrl("git://example.org/acme/app")).toBe("https://example.org/acme/app");
  });

  it("returns null for local paths", () => {
    expect(webUrl("/srv/git/app.git")).toBeNull();
    expect(webUrl("C:/repos/app")).toBeNull();
    expect(webUrl("../app")).toBeNull();
    expect(webUrl("file:///srv/app")).toBeNull();
  });
});

describe("commitUrl", () => {
  it("uses the host's commit path", () => {
    expect(commitUrl("https://github.com/acme/app", "abc")).toBe(
      "https://github.com/acme/app/commit/abc",
    );
    expect(commitUrl("https://bitbucket.org/acme/app", "abc")).toBe(
      "https://bitbucket.org/acme/app/commits/abc",
    );
  });
});
