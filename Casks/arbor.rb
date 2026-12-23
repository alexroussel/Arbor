cask "arbor" do
  version "0.1.5"
  sha256 "263bd40948fe9bc0b2e83f0a69f6c5ec29c17db4918797e5ebe9e8d2a1ed7f8d"

  url "https://github.com/alexroussel/Arbor/releases/download/v#{version}/Arbor_#{version}_universal.dmg"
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
