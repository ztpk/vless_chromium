package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
)

type installOptions struct {
	ExtensionIDs []string
	UserDataDirs []string // extra browser profiles (portable browsers, tests)
	NoCopy       bool     // register the binary in place instead of copying it
}

type nativeManifest struct {
	Name           string   `json:"name"`
	Description    string   `json:"description"`
	Path           string   `json:"path"`
	Type           string   `json:"type"`
	AllowedOrigins []string `json:"allowed_origins"`
}

var extIDRe = regexp.MustCompile(`^[a-p]{32}$`)

func parseInstallArgs(args []string) (installOptions, error) {
	var o installOptions
	for i := 0; i < len(args); i++ {
		a := args[i]
		val := func() (string, error) {
			if k, v, ok := strings.Cut(a, "="); ok && strings.HasPrefix(k, "--") {
				return v, nil
			}
			if i+1 >= len(args) {
				return "", fmt.Errorf("%s needs a value", a)
			}
			i++
			return args[i], nil
		}
		switch {
		case strings.HasPrefix(a, "--extension-id"):
			v, err := val()
			if err != nil {
				return o, err
			}
			for _, id := range strings.Split(v, ",") {
				id = strings.TrimSpace(id)
				if !extIDRe.MatchString(id) {
					return o, fmt.Errorf("invalid extension id %q", id)
				}
				o.ExtensionIDs = append(o.ExtensionIDs, id)
			}
		case strings.HasPrefix(a, "--user-data-dir"):
			v, err := val()
			if err != nil {
				return o, err
			}
			o.UserDataDirs = append(o.UserDataDirs, v)
		case a == "--no-copy":
			o.NoCopy = true
		default:
			return o, fmt.Errorf("unknown option %q", a)
		}
	}
	return o, nil
}

func binaryName() string {
	if runtime.GOOS == "windows" {
		return "vless-chromium-host.exe"
	}
	return "vless-chromium-host"
}

func manifestPath() string {
	return filepath.Join(dataDir(), hostName+".json")
}

func install(o installOptions) error {
	dir := dataDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if p, err := filepath.EvalSymlinks(self); err == nil {
		self = p
	}
	target := filepath.Join(dir, binaryName())
	if o.NoCopy {
		target = self
	} else if !samePath(self, target) {
		if err := copyExecutable(self, target); err != nil {
			return fmt.Errorf("copy host binary: %w", err)
		}
	}
	fmt.Println("Host binary:", target)

	ids := append([]string{}, defaultExtensionIDs...)
	ids = append(ids, o.ExtensionIDs...)
	// Keep IDs added by previous installs.
	if old, err := readManifest(manifestPath()); err == nil {
		for _, origin := range old.AllowedOrigins {
			id := strings.TrimSuffix(strings.TrimPrefix(origin, "chrome-extension://"), "/")
			if extIDRe.MatchString(id) {
				ids = append(ids, id)
			}
		}
	}
	m := nativeManifest{
		Name:        hostName,
		Description: "VLESS Chromium native host (Xray-core)",
		Path:        target,
		Type:        "stdio",
	}
	seen := map[string]bool{}
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			m.AllowedOrigins = append(m.AllowedOrigins, "chrome-extension://"+id+"/")
		}
	}
	sort.Strings(m.AllowedOrigins)
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(manifestPath(), data, 0o644); err != nil {
		return err
	}
	fmt.Println("Manifest:", manifestPath())
	fmt.Println("Allowed extensions:", strings.Join(m.AllowedOrigins, " "))

	registered, err := registerBrowsers(data, o.UserDataDirs)
	if err != nil {
		return err
	}
	if len(registered) == 0 {
		return errors.New("no browser registration was written")
	}
	fmt.Println("Registered for:")
	for _, r := range registered {
		fmt.Println("  -", r)
	}
	fmt.Println()
	fmt.Println("Done. Restart the browser if the extension still reports that the host is missing.")
	return nil
}

func uninstall(purge bool) error {
	removed := unregisterBrowsers()
	for _, r := range removed {
		fmt.Println("Removed:", r)
	}
	_ = os.Remove(manifestPath())
	if purge {
		if err := os.RemoveAll(dataDir()); err != nil {
			fmt.Println("Could not remove", dataDir(), ":", err)
		} else {
			fmt.Println("Removed", dataDir())
		}
	}
	fmt.Println("Uninstalled.")
	return nil
}

func readManifest(path string) (*nativeManifest, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var m nativeManifest
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

func samePath(a, b string) bool {
	ia, err1 := os.Stat(a)
	ib, err2 := os.Stat(b)
	if err1 != nil || err2 != nil {
		return false
	}
	return os.SameFile(ia, ib)
}

func copyExecutable(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := dst + ".new"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		os.Remove(tmp)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, dst); err != nil {
		// Windows: a running host locks its executable, but it can be renamed.
		old := dst + ".old"
		_ = os.Remove(old)
		if err2 := os.Rename(dst, old); err2 != nil {
			os.Remove(tmp)
			return err
		}
		if err := os.Rename(tmp, dst); err != nil {
			os.Remove(tmp)
			return err
		}
	}
	return nil
}

// writeManifestInto writes the manifest into <profileRoot>/NativeMessagingHosts.
func writeManifestInto(profileRoot string, data []byte) (string, error) {
	dir := filepath.Join(profileRoot, "NativeMessagingHosts")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	p := filepath.Join(dir, hostName+".json")
	return p, os.WriteFile(p, data, 0o644)
}
