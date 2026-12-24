cask "smith" do
  arch arm: "aarch64", intel: "x64"

  version "0.8.4"
  sha256 arm:   "b830082ca3175a73283432ec11e2598f5c9e0d93367c364ac739f20bd23114dc",
         intel: "752d5330284340f84c181fe8c462a1bcec8fb15ead81d759d4244a5b38880071"

  url "https://github.com/jeeyo/smith/releases/download/v#{version}/Smith_#{version}_#{arch}.dmg"
  name "Smith"
  desc "Shared board for a leaderless team of coding agents"
  homepage "https://github.com/jeeyo/smith"

  livecheck do
    url :url
    strategy :github_latest
  end

  auto_updates true
  depends_on formula: [
    "git",
    "node@22",
  ]
  depends_on :macos

  app "Smith.app"
  binary "#{appdir}/Smith.app/Contents/MacOS/smith"

  # Smith is not yet signed/notarized with an Apple Developer ID, so Gatekeeper
  # reports the quarantined download as "damaged". Clear the quarantine flag.
  postflight_steps do
    run "/usr/bin/xattr",
        args:           ["-cr", "{{appdir}}/Smith.app"],
        writable_paths: "{{appdir}}/Smith.app"
  end

  zap trash: [
    "~/.smith",
    "~/Library/Application Support/com.jeeyo.smith",
    "~/Library/Application Support/Smith",
    "~/Library/Application Support/smith",
    "~/Library/Caches/com.jeeyo.smith",
    "~/Library/Preferences/com.jeeyo.smith.plist",
    "~/Library/Saved Application State/com.jeeyo.smith.savedState",
  ]
end
