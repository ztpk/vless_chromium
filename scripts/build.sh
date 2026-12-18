#!/usr/bin/env bash
# Builds release artefacts into dist/:
#   vless-chromium-host-<os>-<arch>[.exe]   native host (Xray-core embedded)
#   vless-chromium-extension-<version>.zip  the extension
#   vless-chromium-extension.zip            stable alias for /releases/latest/download/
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

cleanup() {
  rm -f "$ROOT"/host/rsrc_*.syso
}
trap cleanup EXIT

rm -rf "$DIST"
mkdir -p "$DIST"

need_winres=0
for t in "${TARGETS[@]}"; do
  [ "${t%/*}" = "windows" ] && need_winres=1
done

if [ "$need_winres" = "1" ]; then
  if [ ! -f "$ROOT/installer/icon.ico" ]; then
    node "$ROOT/scripts/make-ico.mjs"
  fi
  echo "==> windows resources ($VERSION)"
  (cd host && go run github.com/tc-hib/go-winres@v0.3.3 make \
    --in winres/winres.json \
    --out rsrc \
    --arch amd64,arm64 \
    --product-version "$VERSION" \
    --file-version "$VERSION")
fi

echo "==> host $VERSION"
for t in "${TARGETS[@]}"; do
  os=${t%/*}
  arch=${t#*/}
  ext=""
  [ "$os" = "windows" ] && ext=".exe"
  out="$DIST/vless-chromium-host-$os-$arch$ext"
  echo "    $os/$arch"
  (cd host && CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "-s -w -buildid= -X main.hostVersion=$VERSION" -o "$out" .)
done

echo "==> extension $VERSION"
(cd extension && zip -qr -X "$DIST/vless-chromium-extension-$VERSION.zip" . -x '*.DS_Store')
cp "$DIST/vless-chromium-extension-$VERSION.zip" "$DIST/vless-chromium-extension.zip"

(cd "$DIST" && sha256sum * > SHA256SUMS)
ls -lh "$DIST"
