package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
)

type GeoFile struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	ModTime int64  `json:"modTime"` // unix millis
}

type GeoUpdateParams struct {
	Files []struct {
		Name string `json:"name"`
		URL  string `json:"url"`
	} `json:"files"`
	Proxy string `json:"proxy"`
}

var geoNameRe = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}\.dat$`)

func geoInfo() []GeoFile {
	dir := assetDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return []GeoFile{}
	}
	out := []GeoFile{}
	for _, e := range entries {
		if e.IsDir() || !geoNameRe.MatchString(e.Name()) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		out = append(out, GeoFile{Name: e.Name(), Size: info.Size(), ModTime: info.ModTime().UnixMilli()})
	}
	return out
}

func geoUpdate(ctx context.Context, p GeoUpdateParams) ([]GeoFile, error) {
	if len(p.Files) == 0 {
		return nil, errors.New("no files requested")
	}
	for _, f := range p.Files {
		if !geoNameRe.MatchString(f.Name) {
			return nil, errors.New("invalid file name: " + f.Name)
		}
		if _, err := downloadFile(ctx, f.URL, filepath.Join(assetDir(), f.Name), p.Proxy, 1024); err != nil {
			return nil, errors.New(f.Name + ": " + err.Error())
		}
	}
	return geoInfo(), nil
}
