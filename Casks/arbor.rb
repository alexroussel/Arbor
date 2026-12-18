cask "arbor" do
  version "0.1.1"
  sha256 "54dd783596e9e28bd45e84f017b4fa591a319bdc1559133d98b256724c86a90e"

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
