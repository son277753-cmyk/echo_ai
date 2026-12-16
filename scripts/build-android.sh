#!/usr/bin/env bash
# Build a signed release APK: dist/Echo-<version>.apk
# Needs: JDK 21, Android SDK (ANDROID_HOME) with platform 37 + build-tools, Node 24 for the Capacitor CLI.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./package.json').version")

node scripts/build-app.js
npx cap sync android

# Create a signing key on first run. Keep android/echo-release.jks and
# android/keystore.properties safe: updates must be signed with the same key.
if [ ! -f android/keystore.properties ]; then
  PASS=$(node -e "console.log(require('crypto').randomBytes(18).toString('base64url'))")
  keytool -genkeypair -noprompt -keystore android/echo-release.jks -alias echo -keyalg RSA -keysize 2048 \
    -validity 10000 -storepass "$PASS" -keypass "$PASS" -dname "CN=Echo"
  printf 'storeFile=echo-release.jks\nstorePassword=%s\nkeyAlias=echo\nkeyPassword=%s\n' "$PASS" "$PASS" > android/keystore.properties
fi

(cd android && ./gradlew --no-daemon ${GRADLE_ARGS:-} assembleRelease)
mkdir -p dist
cp android/app/build/outputs/apk/release/app-release.apk "dist/Echo-${VERSION}.apk"
echo "Built dist/Echo-${VERSION}.apk"
