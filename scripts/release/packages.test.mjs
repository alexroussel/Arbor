import assert from "node:assert/strict";
import { test } from "node:test";
import { WINGET_ID, digestsFromAssets, homebrewCask, wingetManifests } from "./packages.mjs";

const hex = (c) => c.repeat(64);
const digests = {
  "Arbor_1.2.3_x64-setup.exe": hex("a"),
  "Arbor_1.2.3_arm64-setup.exe": hex("b"),
  "Arbor_1.2.3_universal.dmg": hex("c"),
};
const args = { version: "1.2.3", repo: "owner/Arbor", date: "2026-12-17", digests };

test("winget manifests list both installers with their hashes", () => {
  const m = wingetManifests(args);
  assert.deepEqual(Object.keys(m).sort(), [
    `${WINGET_ID}.installer.yaml`,
    `${WINGET_ID}.locale.en-US.yaml`,
    `${WINGET_ID}.yaml`,
  ]);
  const inst = m[`${WINGET_ID}.installer.yaml`];
  assert.match(
    inst,
    /Architecture: x64\n {4}InstallerUrl: https:\/\/github.com\/owner\/Arbor\/releases\/download\/v1\.2\.3\/Arbor_1\.2\.3_x64-setup\.exe\n {4}InstallerSha256: A{64}\n/,
  );
  assert.match(inst, /Architecture: arm64\n.*arm64-setup\.exe\n {4}InstallerSha256: B{64}\n/);
  assert.match(inst, /PackageIdentifier: Git\.Git/);
  for (const content of Object.values(m)) assert.match(content, /PackageVersion: 1\.2\.3\n/);
});

test("the cask pins both disk images", () => {
  const cask = homebrewCask(args);
  assert.match(cask, /version "1\.2\.3"/);
  assert.match(cask, new RegExp(`sha256 "${hex("c")}"`));
  assert.match(cask, /Arbor_#\{version\}_universal\.dmg"/);
  assert.doesNotMatch(cask, /\barch\b/);
  // `brew style` wants a macOS-only cask to say so.
  assert.match(cask, /^  depends_on :macos$/m);
  assert.match(cask, /homepage "https:\/\/owner\.github\.io\/Arbor\/"/);
  // The system Git is enough: no second copy from Homebrew.
  assert.doesNotMatch(cask, /depends_on formula/);
  assert.match(cask, /Preferences\/dev\.arbor\.desktop\.plist/);
});

test("pre-releases and missing hashes are refused", () => {
  assert.throws(() => wingetManifests({ ...args, version: "1.3.0-beta.1" }), /stable/);
  assert.throws(() => homebrewCask({ ...args, digests: {} }), /no SHA-256/);
});

test("digests come from the release assets", () => {
  assert.deepEqual(
    digestsFromAssets([
      { name: "a.exe", digest: `sha256:${hex("e")}` },
      { name: "b.txt", digest: null },
    ]),
    { "a.exe": hex("e") },
  );
});
