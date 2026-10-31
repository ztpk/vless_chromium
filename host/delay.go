package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"sync"
	"time"

	xnet "github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/core"
)

type PingTarget struct {
	ID      string `json:"id"`
	Address string `json:"address"`
	Port    int    `json:"port"`
	// Outbounds is used by the real-delay test: the first element is the
	// outbound under test, others are helpers it may reference
	// (e.g. a "fragment" freedom outbound used as dialerProxy).
	Outbounds []json.RawMessage `json:"outbounds,omitempty"`
}

type PingResult struct {
	ID    string `json:"id"`
	Ms    int64  `json:"ms"` // -1 on failure
	Error string `json:"error,omitempty"`
}

type PingParams struct {
	Mode        string       `json:"mode"` // "tcp" or "real"
	Targets     []PingTarget `json:"targets"`
	URL         string       `json:"url"`
	TimeoutMs   int          `json:"timeoutMs"`
	Concurrency int          `json:"concurrency"`
}

const defaultDelayURL = "https://www.gstatic.com/generate_204"

func runPings(ctx context.Context, p PingParams, onResult func(PingResult)) []PingResult {
	if p.TimeoutMs <= 0 {
		p.TimeoutMs = 5000
	}
	if p.Concurrency <= 0 {
		p.Concurrency = 8
	}
	if p.URL == "" {
		p.URL = defaultDelayURL
	}
	timeout := time.Duration(p.TimeoutMs) * time.Millisecond
	results := make([]PingResult, len(p.Targets))
	sem := make(chan struct{}, p.Concurrency)
	var wg sync.WaitGroup
	for i, t := range p.Targets {
		wg.Add(1)
		go func(i int, t PingTarget) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				results[i] = PingResult{ID: t.ID, Ms: -1, Error: "cancelled"}
				return
			}
			defer func() { <-sem }()
			var ms int64
			var err error
			if p.Mode == "real" {
				ms, err = realDelay(ctx, t.Outbounds, p.URL, timeout)
			} else {
				ms, err = tcpPing(ctx, t.Address, t.Port, timeout)
			}
			r := PingResult{ID: t.ID, Ms: ms}
			if err != nil {
				r.Ms = -1
				r.Error = shortError(err)
			}
			results[i] = r
			if onResult != nil {
				onResult(r)
			}
		}(i, t)
	}
	wg.Wait()
	return results
}

func tcpPing(ctx context.Context, host string, port int, timeout time.Duration) (int64, error) {
	if host == "" || port <= 0 || port > 65535 {
		return -1, errors.New("bad address")
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	addr := net.JoinHostPort(host, strconv.Itoa(port))
	// Resolve first so DNS time is not counted as latency.
	if net.ParseIP(host) == nil {
		ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
		if err != nil {
			return -1, err
		}
		if len(ips) == 0 {
			return -1, errors.New("no address")
		}
		addr = net.JoinHostPort(ips[0].IP.String(), strconv.Itoa(port))
	}
	var d net.Dialer
	start := time.Now()
	conn, err := d.DialContext(ctx, "tcp", addr)
	if err != nil {
		return -1, err
	}
	elapsed := time.Since(start)
	_ = conn.Close()
	return max(1, elapsed.Milliseconds()), nil
}

// newOutboundInstance creates a throw-away Xray instance that only contains
// the given outbounds (the first one is the default route).
func newOutboundInstance(outbounds []json.RawMessage) (*core.Instance, error) {
	if len(outbounds) == 0 {
		return nil, errors.New("no outbound")
	}
	doc := map[string]any{"outbounds": outbounds}
	raw, err := json.Marshal(doc)
	if err != nil {
		return nil, err
	}
	cfg, err := BuildConfig(raw)
	if err != nil {
		return nil, err
	}
	stripLogApp(cfg)
	inst, err := core.New(cfg)
	if err != nil {
		return nil, err
	}
	if err := inst.Start(); err != nil {
		_ = inst.Close()
		return nil, err
	}
	return inst, nil
}

func httpClientVia(inst *core.Instance, timeout time.Duration) *http.Client {
	tr := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			dest, err := xnet.ParseDestination(network + ":" + addr)
			if err != nil {
				return nil, err
			}
			return core.Dial(ctx, inst, dest)
		},
		DisableKeepAlives:   true,
		TLSHandshakeTimeout: timeout,
		Proxy:               nil,
	}
	return &http.Client{Transport: tr, Timeout: timeout}
}

func realDelay(ctx context.Context, outbounds []json.RawMessage, url string, timeout time.Duration) (int64, error) {
	inst, err := newOutboundInstance(outbounds)
	if err != nil {
		return -1, fmt.Errorf("config: %w", err)
	}
	defer inst.Close()
	client := httpClientVia(inst, timeout)
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return -1, err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0")
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return -1, err
	}
	elapsed := time.Since(start)
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64*1024))
	_ = resp.Body.Close()
	if resp.StatusCode >= 500 {
		return -1, fmt.Errorf("HTTP %d", resp.StatusCode)
	}
	return max(1, elapsed.Milliseconds()), nil
}

func shortError(err error) string {
	if err == nil {
		return ""
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return "timeout"
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return "timeout"
	}
	s := err.Error()
	if len(s) > 300 {
		s = s[:300] + "…"
	}
	return s
}
