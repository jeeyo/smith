cask "smith" do
  arch arm: "aarch64", intel: "x64"

  version "0.7.0"
  sha256 arm:   "0cbe8b2d01c528c7355a9ec73e3c981895ffa9ac84703a7264f314f0e8a2c89a",
         intel: "6844f520f224ea6c6fa428ee59694f502f5204a488ca52256ab807380870ba80"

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
