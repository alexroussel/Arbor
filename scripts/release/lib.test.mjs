import { test } from "node:test";
import assert from "node:assert/strict";
import {
  UPDATER_PLATFORMS,
  isPrerelease,
  readVersion,
  releaseFiles,
  releaseNotes,
  updaterManifest,
  writeVersion,
} from "./lib.mjs";

const cargo = `[workspace]\nmembers = ["a"]\n\n[workspace.package]\nversion = "0.1.0"\nedition = "2021"\n\n[workspace.dependencies]\nserde = { version = "1" }\n`;

test("reads and writes the version of each kind of file", () => {
  assert.equal(readVersion("Cargo.toml", cargo), "0.1.0");
  const next = writeVersion("Cargo.toml", cargo, "0.2.0");
  assert.equal(readVersion("Cargo.toml", next), "0.2.0");
  assert.match(next, /serde = \{ version = "1" \}/);

  const json = `{\n  "name": "x",\n  "version": "0.1.0",\n  "deps": { "version": "9" }\n}\n`;
  const bumped = writeVersion("a/package.json", json, "1.0.0-beta.1");
  assert.equal(JSON.parse(bumped).version, "1.0.0-beta.1");
  assert.equal(JSON.parse(bumped).deps.version, "9");
  assert.ok(isPrerelease("1.0.0-beta.1"));
  assert.ok(!isPrerelease("1.0.0"));
});

test("keeps installers and update bundles, and names each macOS bundle", () => {
  const mac = releaseFiles("aarch64-apple-darwin", "0.1.0", [
    "dmg/Arbor_0.1.0_aarch64.dmg",
    "macos/Arbor.app/Contents/MacOS/arbor",
    "macos/Arbor.app.tar.gz",
    "macos/Arbor.app.tar.gz.sig",
  ]);
  assert.deepEqual(
    mac.map((f) => [f.name, f.updater]),
    [
      ["Arbor_0.1.0_aarch64.dmg", null],
      ["Arbor_0.1.0_aarch64.app.tar.gz", "darwin-aarch64"],
      ["Arbor_0.1.0_aarch64.app.tar.gz.sig", null],
    ],
  );

  const linux = releaseFiles("x86_64-unknown-linux-gnu", "0.1.0", [
    "appimage/Arbor_0.1.0_amd64.AppImage",
    "appimage/Arbor_0.1.0_amd64.AppImage.sig",
    "appimage/Arbor_0.1.0_amd64.AppImage.tar.gz",
    "deb/Arbor_0.1.0_amd64.deb",
    "deb/Arbor_0.1.0_amd64.deb.sig",
    "rpm/Arbor-0.1.0-1.x86_64.rpm",
  ]);
  assert.deepEqual(
    linux.map((f) => f.name),
    [
      "Arbor_0.1.0_amd64.AppImage",
      "Arbor_0.1.0_amd64.AppImage.sig",
      "Arbor_0.1.0_amd64.deb",
      "Arbor-0.1.0-1.x86_64.rpm",
    ],
  );

  const win = releaseFiles("aarch64-pc-windows-msvc", "0.1.0", [
    "nsis/Arbor_0.1.0_arm64-setup.exe",
    "nsis/Arbor_0.1.0_arm64-setup.exe.sig",
    "msi/Arbor_0.1.0_arm64_en-US.msi",
    "msi/Arbor_0.1.0_arm64_en-US.msi.sig",
  ]);
  assert.deepEqual(
    win.map((f) => [f.name, f.updater]),
    [
      ["Arbor_0.1.0_arm64-setup.exe", "windows-aarch64"],
      ["Arbor_0.1.0_arm64-setup.exe.sig", null],
      ["Arbor_0.1.0_arm64_en-US.msi", null],
    ],
  );

  const universal = releaseFiles("universal-apple-darwin", "0.1.0", [
    "dmg/Arbor_0.1.0_universal.dmg",
    "macos/Arbor.app.tar.gz",
    "macos/Arbor.app.tar.gz.sig",
  ]);
  assert.deepEqual(
    universal.map((f) => f.name),
    ["Arbor_0.1.0_universal.dmg"],
  );
});

test("the updater manifest serves every platform or fails", () => {
  const bundles = UPDATER_PLATFORMS.map((platform) => ({
    platform,
    name: `Arbor ${platform}.bin`,
    signature: "sig\n",
  }));
  const manifest = updaterManifest({
    version: "0.2.0",
    notes: "n",
    date: "2026-12-17T00:00:00.000Z",
    repo: "owner/repo",
    tag: "v0.2.0",
    bundles,
  });
  assert.equal(Object.keys(manifest.platforms).length, 6);
  assert.deepEqual(manifest.platforms["linux-x86_64"], {
    signature: "sig",
    url: "https://github.com/owner/repo/releases/download/v0.2.0/Arbor%20linux-x86_64.bin",
  });
  assert.throws(
    () => updaterManifest({ version: "0.2.0", repo: "o/r", tag: "v", bundles: bundles.slice(1) }),
    /windows-x86_64/,
  );
  assert.throws(
    () =>
      updaterManifest({
        version: "0.2.0",
        repo: "o/r",
        tag: "v",
        bundles: [...bundles, bundles[0]],
      }),
    /two update bundles/,
  );
});

test("release notes group features and fixes", () => {
  const notes = releaseNotes({
    version: "0.2.0",
    repo: "owner/repo",
    first: false,
    subjects: [
      "feat(recovery): add the restore points window",
      "fix: keep the graph",
      "docs: record ADR-052",
      "chore(release): v0.2.0",
    ],
  });
  assert.match(notes, /### New\n\n- \*\*recovery\*\*: add the restore points window/);
  assert.match(notes, /### Fixed\n\n- keep the graph/);
  assert.doesNotMatch(notes, /ADR-052|chore/);
  assert.match(notes, /blob\/v0\.2\.0\/docs\/signing\.md/);

  const first = releaseNotes({ version: "0.1.0", repo: "owner/repo", first: true, subjects: [] });
  assert.match(first, /^First public release/);
});
