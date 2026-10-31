package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type FetchParams struct {
	URL       string            `json:"url"`
	UserAgent string            `json:"userAgent"`
	Headers   map[string]string `json:"headers"`
	// Proxy is empty for a direct connection or e.g. "socks5://127.0.0.1:10808".
	Proxy     string `json:"proxy"`
	TimeoutMs int    `json:"timeoutMs"`
	Insecure  bool   `json:"insecure"`
}

type FetchResult struct {
	Status  int               `json:"status"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
	Body    string            `json:"body"`
}

const maxFetchBody = 32 << 20

func httpClient(proxy string, timeout time.Duration, insecure bool) (*http.Client, error) {
	tr := &http.Transport{
		Proxy:               nil,
		TLSHandshakeTimeout: 20 * time.Second,
		ForceAttemptHTTP2:   true,
	}
	if insecure {
		tr.TLSClientConfig = &tls.Config{InsecureSkipVerify: true}
	}
	if proxy != "" {
		u, err := url.Parse(proxy)
		if err != nil {
			return nil, fmt.Errorf("bad proxy url: %w", err)
		}
		tr.Proxy = http.ProxyURL(u)
	}
	return &http.Client{Transport: tr, Timeout: timeout}, nil
}

func doFetch(ctx context.Context, p FetchParams) (*FetchResult, error) {
	if p.URL == "" {
		return nil, errors.New("empty url")
	}
	u, err := url.Parse(p.URL)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, errors.New("only http(s) urls are supported")
	}
	timeout := time.Duration(p.TimeoutMs) * time.Millisecond
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	client, err := httpClient(p.Proxy, timeout, p.Insecure)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, p.URL, nil)
	if err != nil {
		return nil, err
	}
	ua := p.UserAgent
	if ua == "" {
		ua = "v2rayN/7.15.0"
	}
	req.Header.Set("User-Agent", ua)
	req.Header.Set("Accept", "*/*")
	for k, v := range p.Headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxFetchBody+1))
	if err != nil {
		return nil, err
	}
	if len(body) > maxFetchBody {
		return nil, errors.New("response too large")
	}
	headers := map[string]string{}
	for k, v := range resp.Header {
		headers[strings.ToLower(k)] = strings.Join(v, ", ")
	}
	return &FetchResult{Status: resp.StatusCode, URL: resp.Request.URL.String(), Headers: headers, Body: string(body)}, nil
}

// downloadFile downloads url into dst atomically.
func downloadFile(ctx context.Context, rawURL, dst, proxy string, minSize int64) (int64, error) {
	client, err := httpClient(proxy, 10*time.Minute, false)
	if err != nil {
		return 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return 0, err
	}
	req.Header.Set("User-Agent", "vless-chromium-host/"+hostVersion)
	resp, err := client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return 0, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".download-*")
	if err != nil {
		return 0, err
	}
	n, err := io.Copy(tmp, io.LimitReader(resp.Body, 512<<20))
	cerr := tmp.Close()
	if err == nil {
		err = cerr
	}
	if err == nil && n < minSize {
		err = fmt.Errorf("downloaded file is too small (%d bytes)", n)
	}
	if err != nil {
		_ = os.Remove(tmp.Name())
		return 0, err
	}
	_ = os.Remove(dst) // Windows cannot rename over an existing file
	if err := os.Rename(tmp.Name(), dst); err != nil {
		_ = os.Remove(tmp.Name())
		return 0, err
	}
	return n, nil
}
