#!/bin/sh
# Downloads the VLESS Chromium native host for this machine from the latest
# GitHub release and registers it in every detected Chromium-based browser.
#
#   curl -fsSL https://raw.githubusercontent.com/ztpk/vless_chromium/main/scripts/install.sh | sh
#   curl -fsSL .../install.sh | sh -s -- --extension-id <id>   # for a non-default extension ID
set -eu

REPO="ztpk/vless_chromium"
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "Unsupported OS: $(uname -s). On Windows download the .exe from https://github.com/$REPO/releases" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac

name="vless-chromium-host-$os-$arch"
url="https://github.com/$REPO/releases/latest/download/$name"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

echo "Downloading $url"
if command -v curl >/dev/null 2>&1; then
  curl -fL --progress-bar -o "$tmp/$name" "$url"
else
  wget -q --show-progress -O "$tmp/$name" "$url"
fi
chmod +x "$tmp/$name"
if [ "$os" = darwin ]; then
  xattr -d com.apple.quarantine "$tmp/$name" 2>/dev/null || true
fi
"$tmp/$name" install "$@"
