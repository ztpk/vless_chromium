//go:build !windows

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
)

// Browser profile roots relative to the user's config directory. Chromium
// based browsers look for <root>/NativeMessagingHosts/<name>.json.
var linuxBrowserRoots = []string{
	"google-chrome",
	"google-chrome-beta",
	"google-chrome-unstable",
	"chromium",
	"BraveSoftware/Brave-Browser",
	"BraveSoftware/Brave-Browser-Beta",
	"BraveSoftware/Brave-Browser-Nightly",
	"microsoft-edge",
	"microsoft-edge-beta",
	"microsoft-edge-dev",
	"vivaldi",
	"vivaldi-snapshot",
	"opera",
	"opera-beta",
	"yandex-browser",
	"yandex-browser-beta",
	"thorium",
	"net.imput.helium",
	"cromite",
}

var macBrowserRoots = []string{
	"Google/Chrome",
	"Google/Chrome Beta",
	"Google/Chrome Dev",
	"Google/Chrome Canary",
	"Chromium",
	"BraveSoftware/Brave-Browser",
	"BraveSoftware/Brave-Browser-Beta",
	"BraveSoftware/Brave-Browser-Nightly",
	"Microsoft Edge",
	"Microsoft Edge Beta",
	"Microsoft Edge Dev",
	"Vivaldi",
	"Yandex/YandexBrowser",
	"com.operasoftware.Opera",
	"Arc/User Data",
	"Thorium",
	"net.imput.helium",
}

func browserBase() (string, []string, []string) {
	home, _ := os.UserHomeDir()
	if runtime.GOOS == "darwin" {
		return filepath.Join(home, "Library", "Application Support"), macBrowserRoots, []string{"Google/Chrome", "Chromium"}
	}
	cfg := os.Getenv("XDG_CONFIG_HOME")
	if cfg == "" {
		cfg = filepath.Join(home, ".config")
	}
	return cfg, linuxBrowserRoots, []string{"google-chrome", "chromium"}
}

func registerBrowsers(manifest []byte, extraRoots []string) ([]string, error) {
	base, roots, fallback := browserBase()
	var done []string
	for _, r := range roots {
		root := filepath.Join(base, r)
		if st, err := os.Stat(root); err != nil || !st.IsDir() {
			continue
		}
		p, err := writeManifestInto(root, manifest)
		if err != nil {
			fmt.Println("  skip", root, ":", err)
			continue
		}
		done = append(done, p)
	}
	if len(done) == 0 {
		// No browser profile yet: register for the most common ones anyway.
		for _, r := range fallback {
			p, err := writeManifestInto(filepath.Join(base, r), manifest)
			if err == nil {
				done = append(done, p)
			}
		}
	}
	for _, root := range extraRoots {
		p, err := writeManifestInto(root, manifest)
		if err != nil {
			return done, err
		}
		done = append(done, p)
	}
	return done, nil
}

func unregisterBrowsers() []string {
	base, roots, _ := browserBase()
	var removed []string
	for _, r := range roots {
		p := filepath.Join(base, r, "NativeMessagingHosts", hostName+".json")
		if err := os.Remove(p); err == nil {
			removed = append(removed, p)
		}
	}
	return removed
}
