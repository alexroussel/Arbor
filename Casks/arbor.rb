cask "arbor" do
  arch arm: "aarch64", intel: "x64"

  version "0.1.0"
  sha256 arm:   "f2b9cf89679b3a55a55fc613928da6ae8324468a6a80f0a26974002a353d270d",
         intel: "2914e35d33dfea44a6a05f7dba17637abefe426a0f5976487eb226f3ad0d96b8"

  url "https://github.com/alexroussel/Arbor/releases/download/v#{version}/Arbor_#{version}_#{arch}.dmg"
  name "Arbor"
  desc "Visual Git client"
  homepage "https://alexroussel.github.io/Arbor/"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on :macos

  app "Arbor.app"

  zap trash: [
    "~/Library/Application Support/dev.arbor.desktop",
    "~/Library/Caches/dev.arbor.desktop",
    "~/Library/Preferences/dev.arbor.desktop.plist",
    "~/Library/WebKit/dev.arbor.desktop",
  ]

  caveats <<~EOS
    Arbor needs Git 2.40 or later: the Xcode Command Line Tools provide it
    (xcode-select --install), or brew install git.
  EOS
end
