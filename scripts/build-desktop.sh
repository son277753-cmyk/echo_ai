#!/usr/bin/env bash
# Build portable desktop apps from the offline bundle:
#   dist/Echo-<version>-windows-x64.zip    (unzip, run Echo.exe)
#   dist/Echo-<version>-linux-x64.tar.gz   (extract, run ./echo)
# Downloads the official Electron runtime from GitHub and checks its SHA-256.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")
ELECTRON=${ELECTRON_VERSION:-45.7.0}
CACHE=${ELECTRON_CACHE:-.cache/electron}
WORK=dist/desktop-build

node scripts/build-app.js
mkdir -p "$CACHE"
curl -sSfL -o "$CACHE/SHASUMS256-$ELECTRON.txt" "https://github.com/electron/electron/releases/download/v$ELECTRON/SHASUMS256.txt"

package() { # $1 = electron platform, $2 = output name
  local zip="electron-v$ELECTRON-$1.zip"
  [ -f "$CACHE/$zip" ] || curl -sSfL -o "$CACHE/$zip" "https://github.com/electron/electron/releases/download/v$ELECTRON/$zip"
  (cd "$CACHE" && grep " \*\?$zip\$" "SHASUMS256-$ELECTRON.txt" | sha256sum -c --quiet -)
  local dir="$WORK/$2"
  rm -rf "$dir" && mkdir -p "$dir"
  unzip -q "$CACHE/$zip" -d "$dir"
  rm -f "$dir/resources/default_app.asar"
  mkdir -p "$dir/resources/app"
  cp desktop/main.js "$dir/resources/app/"
  cp assets/icon-256.png "$dir/resources/app/icon.png"
  cp -r dist/app "$dir/resources/app/www"
  printf '{ "name": "echo", "productName": "Echo", "version": "%s", "main": "main.js" }\n' "$VERSION" > "$dir/resources/app/package.json"
}

package win32-x64 Echo
mv "$WORK/Echo/electron.exe" "$WORK/Echo/Echo.exe"
rm -f "dist/Echo-$VERSION-windows-x64.zip"
(cd "$WORK" && zip -qr -9 "../Echo-$VERSION-windows-x64.zip" Echo)

package linux-x64 echo
mv "$WORK/echo/electron" "$WORK/echo/echo"
tar -C "$WORK" -czf "dist/Echo-$VERSION-linux-x64.tar.gz" echo

rm -rf "$WORK"
ls -lh dist/Echo-"$VERSION"-*
