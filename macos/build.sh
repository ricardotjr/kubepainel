#!/bin/bash
# Gera dist/Kubepainel.app com o servidor e o Node embutidos.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="${1:-dist}"
NODE_VERSION=v24.24.0
case "$(uname -m)" in # checksums de https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
  arm64) NODE_ARCH=arm64; SHA=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14 ;;
  *) NODE_ARCH=x64; SHA=584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272 ;;
esac
BASE="node-$NODE_VERSION-darwin-$NODE_ARCH"
TARBALL=".cache/$BASE.tar.gz"
if [ ! -f "$TARBALL" ]; then
  echo "Baixando $BASE.tar.gz de nodejs.org…"
  mkdir -p .cache
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$BASE.tar.gz" -o "$TARBALL.part"
  mv "$TARBALL.part" "$TARBALL"
fi
if ! echo "$SHA  $TARBALL" | shasum -a 256 -c - >/dev/null; then
  echo "Checksum não confere: $TARBALL. Apague o arquivo e tente de novo." >&2
  exit 1
fi
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
APP="$TMP/Kubepainel.app/Contents"
mkdir -p "$APP/MacOS" "$APP/Helpers" "$APP/Resources/server" "$TMP/icon.iconset"

swiftc -O ${SWIFT_FLAGS:-} -target "$(uname -m)-apple-macos14.5" macos/main.swift -o "$APP/MacOS/Kubepainel" &
SWIFT_PID=$!
swift macos/icon.swift public/icon.svg "$TMP/icon.iconset"
iconutil -c icns "$TMP/icon.iconset" -o "$APP/Resources/icon.icns"
wait $SWIFT_PID

tar -xzf "$TARBALL" -C "$TMP" "$BASE/bin/node"
cp "$TMP/$BASE/bin/node" "$APP/Helpers/node"
cp -R server.mjs package.json lib public "$APP/Resources/server/"
VERSION="$(node -p 'require("./package.json").version')"
cat > "$APP/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>Kubepainel</string>
<key>CFBundleIdentifier</key><string>local.kubepainel</string>
<key>CFBundleExecutable</key><string>Kubepainel</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string>
<key>CFBundleVersion</key><string>$VERSION</string>
<key>CFBundleDevelopmentRegion</key><string>pt-BR</string>
<key>LSMinimumSystemVersion</key><string>14.5</string>
<key>NSHighResolutionCapable</key><true/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
find "$TMP/Kubepainel.app" -name .DS_Store -delete
xattr -cr "$TMP/Kubepainel.app"
codesign --force --sign - "$TMP/Kubepainel.app"
codesign --verify --deep --strict "$TMP/Kubepainel.app"
mkdir -p "$OUT"
rm -rf "$OUT/Kubepainel.app"
ditto "$TMP/Kubepainel.app" "$OUT/Kubepainel.app"
echo "Pronto: $OUT/Kubepainel.app ($(du -sh "$OUT/Kubepainel.app" | cut -f1 | tr -d ' '))"
