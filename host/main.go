// Command vless-chromium-host is the native messaging host for the
// "VLESS Chromium" browser extension. It embeds Xray-core, runs it as a local
// SOCKS5/HTTP proxy for the browser and provides helper services (latency
// tests, subscription downloads, QR codes, geo files).
//
// Usage:
//
//	vless-chromium-host install [--extension-id ID]... [--user-data-dir DIR]...
//	vless-chromium-host uninstall [--purge]
//	vless-chromium-host run config.json     # run an Xray config in the foreground
//	vless-chromium-host version
//
// When started without arguments (e.g. by double-clicking) it installs itself.
package main

import (
	"bufio"
	"fmt"
	"log"
	"os"
	"os/signal"
	"runtime"
	"strings"

	"github.com/xtls/xray-core/core"
)

var hostVersion = "1.0.2"

const (
	hostName = "com.ztpk.vless_chromium"
)

// Extension IDs allowed by default:
//   - dodglaofcfghdbelafjkjdgfehkeoikj: unpacked/GitHub build (derived from extension/manifest.json "key")
//   - ojoodflbgenhfhglpehnlnaonjgdbnkl: Opera Add-ons store build (Opera & Yandex Browser)
var defaultExtensionIDs = []string{
	"dodglaofcfghdbelafjkjdgfehkeoikj",
	"ojoodflbgenhfhglpehnlnaonjgdbnkl",
}

func main() {
	args := os.Args[1:]
	if launchedByBrowser(args) {
		serveNative()
		return
	}
	if len(args) == 0 {
		interactiveInstall()
		return
	}
	switch args[0] {
	case "install":
		opts, err := parseInstallArgs(args[1:])
		if err != nil {
			fatal(err)
		}
		if err := install(opts); err != nil {
			fatal(err)
		}
	case "uninstall":
		purge := false
		for _, a := range args[1:] {
			if a == "--purge" {
				purge = true
			}
		}
		if err := uninstall(purge); err != nil {
			fatal(err)
		}
	case "run":
		if len(args) < 2 {
			fatal(fmt.Errorf("usage: %s run config.json", os.Args[0]))
		}
		runForeground(args[1])
	case "version", "--version", "-v":
		fmt.Printf("vless-chromium-host %s (Xray-core %s, %s/%s)\n", hostVersion, core.Version(), runtime.GOOS, runtime.GOARCH)
	case "help", "--help", "-h":
		fmt.Println(usage)
	default:
		fmt.Fprintln(os.Stderr, usage)
		os.Exit(2)
	}
}

const usage = `vless-chromium-host — native helper for the VLESS Chromium extension

  install [--extension-id ID]... [--user-data-dir DIR]...
                  copy the host to the user data folder and register it
                  in all detected Chromium-based browsers
  uninstall [--purge]
                  remove the registration (and the data folder with --purge)
  run CONFIG      run an Xray JSON config in the foreground (debugging)
  version         print versions`

// Chrome passes the caller origin ("chrome-extension://<id>/") as the first
// argument; on Windows it also appends --parent-window=<hwnd>.
func launchedByBrowser(args []string) bool {
	for _, a := range args {
		if strings.HasPrefix(a, "chrome-extension://") {
			return true
		}
	}
	return false
}

func serveNative() {
	// Stdout is the native messaging channel. Everything else that would be
	// printed there (Xray's console logger, the log package) is redirected
	// into a pipe and forwarded to the extension as log events.
	channel := os.Stdout
	pr, pw, err := os.Pipe()
	if err != nil {
		fatal(err)
	}
	os.Stdout = pw
	log.SetOutput(pw)
	resetDefaultLogger()

	_ = os.MkdirAll(assetDir(), 0o755)
	_ = os.Setenv("XRAY_LOCATION_ASSET", assetDir())

	msg := NewMessenger(os.Stdin, channel)
	logs := NewLogCollector(func(e string, d any) { _ = msg.Send(Event{Event: e, Data: d}) })
	go logs.Consume(pr)

	srv := NewServer(msg, logs)
	if err := srv.Serve(); err != nil {
		fmt.Fprintln(os.Stderr, "native messaging:", err)
		os.Exit(1)
	}
}

func runForeground(path string) {
	raw, err := os.ReadFile(path)
	if err != nil {
		fatal(err)
	}
	if os.Getenv("XRAY_LOCATION_ASSET") == "" {
		_ = os.Setenv("XRAY_LOCATION_ASSET", assetDir())
	}
	cm := NewCoreManager(nil)
	if _, err := cm.Start(raw, nil); err != nil {
		fatal(err)
	}
	fmt.Println("Xray is running, press Ctrl+C to stop")
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, os.Interrupt)
	<-sig
	cm.Stop()
}

func interactiveInstall() {
	fmt.Println("VLESS Chromium — native host installer")
	fmt.Println()
	err := install(installOptions{})
	if err != nil {
		fmt.Println()
		fmt.Println("ERROR:", err)
	}
	fmt.Println()
	fmt.Print("Press Enter to close this window...")
	_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil {
		os.Exit(1)
	}
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "error:", err)
	os.Exit(1)
}
