package main

import (
	"os"
	"path/filepath"
	"runtime"
)

const appDirName = "vless-chromium"

// dataDir is where the installed host binary, its manifest and geo files live.
func dataDir() string {
	if d := os.Getenv("VLESS_CHROMIUM_HOME"); d != "" {
		return d
	}
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "windows":
		if d := os.Getenv("LOCALAPPDATA"); d != "" {
			return filepath.Join(d, appDirName)
		}
		return filepath.Join(home, "AppData", "Local", appDirName)
	case "darwin":
		return filepath.Join(home, "Library", "Application Support", appDirName)
	default:
		if d := os.Getenv("XDG_DATA_HOME"); d != "" {
			return filepath.Join(d, appDirName)
		}
		return filepath.Join(home, ".local", "share", appDirName)
	}
}

// assetDir holds geoip.dat / geosite.dat.
func assetDir() string {
	return filepath.Join(dataDir(), "assets")
}
