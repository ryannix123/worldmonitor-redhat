#!/bin/bash
# =============================================================================
# Build "World Monitor.app" on this Mac.
#
#   ./podman/macos/build-app.sh              installs to ~/Applications
#   ./podman/macos/build-app.sh /Applications
#
# Uses only tools that ship with macOS (osacompile, sips, iconutil, codesign),
# so no Xcode. Building on the Mac that runs it means the app is never
# quarantined, so Gatekeeper doesn't stop it at first launch. Don't AirDrop
# or email a built copy to another Mac: build it there instead.
#
# The app remembers where this checkout is. If you move the folder, run this
# script again from the new location.
# =============================================================================
set -euo pipefail

[[ "$(uname -s)" == "Darwin" ]] || { echo "This builds a macOS app; run it on a Mac." >&2; exit 1; }

HERE="$(cd "$(dirname "$0")" && pwd)"
PODMAN_DIR="$(cd "$HERE/.." && pwd)"
DEST="${1:-$HOME/Applications}"
APP="$DEST/World Monitor.app"
BUNDLE_ID="io.github.ryannix123.worldmonitor"

for f in "World Monitor.applescript" launcher.sh icon.png; do
  [[ -f "$HERE/$f" ]] || { echo "Missing $HERE/$f" >&2; exit 1; }
done
[[ -f "$PODMAN_DIR/deploy.sh" ]] || { echo "Missing $PODMAN_DIR/deploy.sh" >&2; exit 1; }

mkdir -p "$DEST"
rm -rf "$APP"

echo "Compiling the app..."
osacompile -o "$APP" "$HERE/World Monitor.applescript"

# Where the repo's podman/ folder is. The app reads this at launch.
printf '%s' "$PODMAN_DIR" > "$APP/Contents/Resources/podman-dir"
chmod +x "$HERE/launcher.sh" "$PODMAN_DIR/deploy.sh"

echo "Adding the icon..."
tmp="$(mktemp -d)"
iconset="$tmp/AppIcon.iconset"
mkdir "$iconset"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$HERE/icon.png" --out "$iconset/icon_${s}x${s}.png" >/dev/null
  d=$(( s * 2 ))
  sips -z "$d" "$d" "$HERE/icon.png" --out "$iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$APP/Contents/Resources/applet.icns"
rm -rf "$tmp"

plist="$APP/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BUNDLE_ID" "$plist" 2>/dev/null \
  || /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string $BUNDLE_ID" "$plist"

# osacompile signs the bundle ad hoc; adding the icon and podman-dir broke that
# seal, so sign it again (still ad hoc: no developer account involved).
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 \
  || echo "Note: couldn't re-sign the app ad hoc; it should still run when built locally."

# Nudge Finder and the Dock to pick up the new icon.
touch "$APP"

echo
echo "Built: $APP"
echo "Open it from Launchpad or Spotlight (\"World Monitor\"), or drag it to the Dock."
