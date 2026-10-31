#!/usr/bin/env bash
# Builds release artefacts into dist/:
#   vless-chromium-host-<os>-<arch>[.exe]   native host (Xray-core embedded)
#   vless-chromium-extension-<version>.zip  the extension
#   SHA256SUMS
#
# Usage: scripts/build.sh [os/arch ...]   (default: all supported targets)
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$(pwd)
DIST="$ROOT/dist"
VERSION=$(node -p "require('./extension/manifest.json').version")
TARGETS=("$@")
if [ ${#TARGETS[@]} -eq 0 ]; then
  TARGETS=(windows/amd64 windows/arm64 darwin/amd64 darwin/arm64 linux/amd64 linux/arm64)
fi

rm -rf "$DIST"
mkdir -p "$DIST"

echo "==> host $VERSION"
for t in "${TARGETS[@]}"; do
  os=${t%/*}
  arch=${t#*/}
  ext=""
  [ "$os" = "windows" ] && ext=".exe"
  out="$DIST/vless-chromium-host-$os-$arch$ext"
  echo "    $os/$arch"
  (cd host && CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w -buildid=" -o "$out" .)
done

echo "==> extension $VERSION"
(cd extension && zip -qr -X "$DIST/vless-chromium-extension-$VERSION.zip" . -x '*.DS_Store')

(cd "$DIST" && sha256sum * > SHA256SUMS)
ls -lh "$DIST"
