#!/bin/sh
# Downloads the VLESS Chromium native host (and unpacked extension if unzip is
# available) from the latest GitHub release and registers the host in every
# detected Chromium-based browser.
#
#   curl -fsSL https://raw.githubusercontent.com/ztpk/vless_chromium/main/scripts/install.sh | sh
#   curl -fsSL .../install.sh | sh -s -- --extension-id <id>   # for a non-default extension ID
set -eu

REPO="ztpk/vless_chromium"
case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) echo "Unsupported OS: $(uname -s). On Windows download VLESS-Chromium-Setup.exe from https://github.com/$REPO/releases" >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  arm64 | aarch64) arch=arm64 ;;
  *) echo "Unsupported CPU: $(uname -m)" >&2; exit 1 ;;
esac

download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fL --progress-bar -o "$2" "$1"
  else
    wget -q --show-progress -O "$2" "$1"
  fi
}

base="https://github.com/$REPO/releases/latest/download"
name="vless-chromium-host-$os-$arch"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

echo "Downloading $base/$name"
download "$base/$name" "$tmp/$name"
chmod +x "$tmp/$name"
if [ "$os" = darwin ]; then
  xattr -d com.apple.quarantine "$tmp/$name" 2>/dev/null || true
fi
"$tmp/$name" install "$@"

if [ -n "${VLESS_CHROMIUM_HOME:-}" ]; then
  data_dir="$VLESS_CHROMIUM_HOME"
elif [ "$os" = darwin ]; then
  data_dir="$HOME/Library/Application Support/vless-chromium"
else
  data_dir="${XDG_DATA_HOME:-$HOME/.local/share}/vless-chromium"
fi
ext_dir="$data_dir/extension"

if command -v unzip >/dev/null 2>&1; then
  echo "Downloading extension into $ext_dir"
  if download "$base/vless-chromium-extension.zip" "$tmp/extension.zip"; then
    rm -rf "$ext_dir"
    mkdir -p "$ext_dir"
    unzip -qo "$tmp/extension.zip" -d "$ext_dir"
    echo ""
    echo "Extension folder: $ext_dir"
    echo "Open chrome://extensions (or browser://extensions in Yandex), enable Developer mode, and load this folder."
  fi
fi
