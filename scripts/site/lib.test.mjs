import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { downloadFiles, fillPage, localAssets } from "./lib.mjs";
import { releaseFiles } from "../release/lib.mjs";

test("fillPage replaces every placeholder and refuses unknown ones", () => {
  assert.equal(fillPage("v{{VERSION}} {{REPO}}", { VERSION: "1.2.3", REPO: "o/r" }), "v1.2.3 o/r");
  assert.throws(() => fillPage("{{NOPE}}", {}), /no value/);
});

test("the page links only to files a release contains", () => {
  const html = fillPage(readFileSync("site/index.html", "utf8"), {
    VERSION: "0.1.0",
    REPO: "o/r",
  });
  const linked = downloadFiles(html);
  assert.ok(linked.length >= 13, `only ${linked.length} downloads found`);
  // The names the release assembly keeps for the files tauri-action builds.
  const built = {
    "x86_64-pc-windows-msvc": ["Arbor_0.1.0_x64-setup.exe", "Arbor_0.1.0_x64_en-US.msi"],
    "aarch64-pc-windows-msvc": ["Arbor_0.1.0_arm64-setup.exe", "Arbor_0.1.0_arm64_en-US.msi"],
    "universal-apple-darwin": ["Arbor_0.1.0_universal.dmg"],
    "aarch64-apple-darwin": ["Arbor_0.1.0_aarch64.dmg"],
    "x86_64-apple-darwin": ["Arbor_0.1.0_x64.dmg"],
    "x86_64-unknown-linux-gnu": [
      "Arbor_0.1.0_amd64.AppImage",
      "Arbor_0.1.0_amd64.deb",
      "Arbor-0.1.0-1.x86_64.rpm",
    ],
    "aarch64-unknown-linux-gnu": [
      "Arbor_0.1.0_aarch64.AppImage",
      "Arbor_0.1.0_arm64.deb",
      "Arbor-0.1.0-1.aarch64.rpm",
    ],
  };
  const released = new Set(
    Object.entries(built).flatMap(([target, files]) =>
      releaseFiles(target, "0.1.0", files).map((f) => f.name),
    ),
  );
  assert.deepEqual(
    linked.filter((f) => !released.has(f)),
    [],
  );
  assert.ok(localAssets(html).includes("assets/icon.svg"));
});
