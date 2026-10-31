//go:build windows

package main

import (
	"fmt"

	"golang.org/x/sys/windows/registry"
)

// On Windows Chromium-based browsers find native hosts through the registry:
// HKCU\<vendor key>\NativeMessagingHosts\<name> = <path to manifest>.
var windowsBrowserKeys = []string{
	`Software\Google\Chrome`,
	`Software\Chromium`,
	`Software\Microsoft\Edge`,
	`Software\BraveSoftware\Brave-Browser`,
	`Software\Vivaldi`,
	`Software\Yandex\YandexBrowser`,
	`Software\Opera Software`,
	`Software\Thorium`,
	`Software\imput\Helium`,
}

func registerBrowsers(manifest []byte, extraRoots []string) ([]string, error) {
	var done []string
	for _, k := range windowsBrowserKeys {
		path := k + `\NativeMessagingHosts\` + hostName
		key, _, err := registry.CreateKey(registry.CURRENT_USER, path, registry.SET_VALUE)
		if err != nil {
			fmt.Println("  skip", path, ":", err)
			continue
		}
		err = key.SetStringValue("", manifestPath())
		key.Close()
		if err != nil {
			fmt.Println("  skip", path, ":", err)
			continue
		}
		done = append(done, `HKCU\`+path)
	}
	for _, root := range extraRoots {
		p, err := writeManifestInto(root, manifest)
		if err == nil {
			done = append(done, p)
		}
	}
	return done, nil
}

func unregisterBrowsers() []string {
	var removed []string
	for _, k := range windowsBrowserKeys {
		path := k + `\NativeMessagingHosts\` + hostName
		if err := registry.DeleteKey(registry.CURRENT_USER, path); err == nil {
			removed = append(removed, `HKCU\`+path)
		}
	}
	return removed
}
