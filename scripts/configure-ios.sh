#!/usr/bin/env bash
set -euo pipefail

PLIST="ios/App/App/Info.plist"
if [ ! -f "$PLIST" ]; then
  echo "[ERROR] $PLIST not found. Run 'npx cap add ios' first."
  exit 1
fi

PB="/usr/libexec/PlistBuddy"

set_bool() {
  local key="$1"
  local val="$2"
  "$PB" -c "Set :${key} ${val}" "$PLIST" 2>/dev/null || "$PB" -c "Add :${key} bool ${val}" "$PLIST"
}

set_string() {
  local key="$1"
  local val="$2"
  "$PB" -c "Set :${key} ${val}" "$PLIST" 2>/dev/null || "$PB" -c "Add :${key} string ${val}" "$PLIST"
}

echo "[iOS Config] Patching $PLIST..."

# Expose Documents/ in iOS Files App -> "On My iPhone / RO Survivors"
set_bool "UIFileSharingEnabled" "true"
set_bool "LSSupportsOpeningDocumentsInPlace" "true"

# Display name & full-screen game presentation
set_string "CFBundleDisplayName" "RO Survivors"
set_bool "UIStatusBarHidden" "true"
set_bool "UIViewControllerBasedStatusBarAppearance" "false"
set_bool "UIRequiresFullScreen" "true"

# Ensure Landscape + Portrait orientations
"$PB" -c "Delete :UISupportedInterfaceOrientations" "$PLIST" 2>/dev/null || true
"$PB" -c "Add :UISupportedInterfaceOrientations array" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations:0 string UIInterfaceOrientationLandscapeLeft" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations:1 string UIInterfaceOrientationLandscapeRight" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations:2 string UIInterfaceOrientationPortrait" "$PLIST"

"$PB" -c "Delete :UISupportedInterfaceOrientations~ipad" "$PLIST" 2>/dev/null || true
"$PB" -c "Add :UISupportedInterfaceOrientations~ipad array" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations~ipad:0 string UIInterfaceOrientationLandscapeLeft" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations~ipad:1 string UIInterfaceOrientationLandscapeRight" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations~ipad:2 string UIInterfaceOrientationPortrait" "$PLIST"
"$PB" -c "Add :UISupportedInterfaceOrientations~ipad:3 string UIInterfaceOrientationPortraitUpsideDown" "$PLIST"

# Validate plist integrity & assert Files sharing flags
plutil -lint "$PLIST"
UFS=$("$PB" -c "Print :UIFileSharingEnabled" "$PLIST")
LSO=$("$PB" -c "Print :LSSupportsOpeningDocumentsInPlace" "$PLIST")
echo "[iOS Config] UIFileSharingEnabled=$UFS, LSSupportsOpeningDocumentsInPlace=$LSO"
if [ "$UFS" != "true" ] || [ "$LSO" != "true" ]; then
  echo "[ERROR] Files sharing keys were not set properly!"
  exit 1
fi

# Generate 1024x1024 AppIcon from bundled RO icon (macOS sips)
ICON_SRC=""
if [ -f "www/app-icons/app-ro-192.png" ]; then
  ICON_SRC="www/app-icons/app-ro-192.png"
elif [ -f "www/app-icons/app-ro-apple-180.png" ]; then
  ICON_SRC="www/app-icons/app-ro-apple-180.png"
fi

ICON_DST="ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png"
if [ -n "$ICON_SRC" ] && [ -d "$(dirname "$ICON_DST")" ]; then
  echo "[iOS Config] Updating AppIcon from $ICON_SRC -> $ICON_DST"
  sips -z 1024 1024 -s format png "$ICON_SRC" --out "$ICON_DST" >/dev/null
fi

echo "[iOS Config] Done."
