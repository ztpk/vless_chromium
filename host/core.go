package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	applog "github.com/xtls/xray-core/app/log"
	xlog "github.com/xtls/xray-core/common/log"
	"github.com/xtls/xray-core/common/serial"
	"github.com/xtls/xray-core/core"
	"github.com/xtls/xray-core/features/stats"
	xserial "github.com/xtls/xray-core/infra/conf/serial"

	// Register every Xray protocol, transport and feature.
	_ "github.com/xtls/xray-core/main/distro/all"
)

// CorePorts reports the actual local ports Xray bound to (which may differ
// from the requested ports when Windows Hyper-V/WinNAT reserves a port range
// or another app already occupies the configured port).
type CorePorts struct {
	Socks int `json:"socksPort,omitempty"`
	HTTP  int `json:"httpPort,omitempty"`
}

// CoreManager owns the single long-running Xray instance that serves the
// browser's proxy traffic.
type CoreManager struct {
	mu        sync.Mutex
	inst      *core.Instance
	startedAt time.Time
	ports     CorePorts
	stats     stats.Manager
	tags      []string
	stopTick  chan struct{}
	emit      func(event string, data any)
	last      trafficSample
}

type trafficSample struct {
	at               time.Time
	up, down         int64
	upRate, downRate int64
}

type TrafficStats struct {
	Running  bool                `json:"running"`
	Uptime   int64               `json:"uptime"` // seconds
	Up       int64               `json:"up"`     // bytes through the main (first stat tag) outbound
	Down     int64               `json:"down"`
	UpRate   int64               `json:"upRate"` // bytes per second
	DownRate int64               `json:"downRate"`
	ByTag    map[string][2]int64 `json:"byTag,omitempty"`
}

func NewCoreManager(emit func(string, any)) *CoreManager {
	return &CoreManager{emit: emit}
}

// BuildConfig parses an Xray JSON config (comments allowed).
func BuildConfig(raw []byte) (*core.Config, error) {
	return xserial.LoadJSONConfig(bytes.NewReader(raw))
}

// stripLogApp removes the log app from a config. Xray's log handler is a
// process-wide singleton, so auxiliary instances (delay tests) must not
// replace the handler of the main instance.
func stripLogApp(cfg *core.Config) {
	logType := serial.GetMessageType(&applog.Config{})
	apps := cfg.App[:0]
	for _, a := range cfg.App {
		if a.Type == logType {
			continue
		}
		apps = append(apps, a)
	}
	cfg.App = apps
}

func configBytes(v json.RawMessage) ([]byte, error) {
	if len(v) == 0 {
		return nil, errors.New("empty config")
	}
	// Accept both a JSON object and a JSON string containing the config.
	if v[0] == '"' {
		var s string
		if err := json.Unmarshal(v, &s); err != nil {
			return nil, err
		}
		return []byte(s), nil
	}
	return v, nil
}

func portAvailable(listen string, port int, checkUDP bool) bool {
	if port <= 0 || port > 65535 {
		return false
	}
	addr := net.JoinHostPort(listen, strconv.Itoa(port))
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return false
	}
	_ = ln.Close()
	if checkUDP {
		pc, err := net.ListenPacket("udp", addr)
		if err != nil {
			return false
		}
		_ = pc.Close()
	}
	return true
}

func pickFreePort(listen string, checkUDP bool, used map[int]bool) (int, error) {
	for range 16 {
		ln, err := net.Listen("tcp", net.JoinHostPort(listen, "0"))
		if err != nil {
			return 0, err
		}
		port := ln.Addr().(*net.TCPAddr).Port
		_ = ln.Close()
		if used[port] {
			continue
		}
		if checkUDP {
			pc, err := net.ListenPacket("udp", net.JoinHostPort(listen, strconv.Itoa(port)))
			if err != nil {
				continue
			}
			_ = pc.Close()
		}
		return port, nil
	}
	return 0, errors.New("could not find a free local port")
}

func isBindError(err error) bool {
	if err == nil {
		return false
	}
	s := strings.ToLower(err.Error())
	return strings.Contains(s, "bind:") || strings.Contains(s, "failed to listen")
}

// resolveInboundPorts checks each local inbound port in an Xray JSON config.
// If a requested port cannot be bound (e.g. reserved by Windows Hyper-V/WinNAT
// or occupied by another program) — or when forceReassign is true — it picks a
// free ephemeral port from the OS and rewrites the config accordingly.
func resolveInboundPorts(raw []byte, forceReassign bool) ([]byte, CorePorts, error) {
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		// Non-standard JSON (e.g. JSONC with comments in `run` mode): leave untouched.
		return raw, CorePorts{}, nil
	}
	inbounds, ok := doc["inbounds"].([]any)
	if !ok || len(inbounds) == 0 {
		return raw, CorePorts{}, nil
	}
	var ports CorePorts
	used := map[int]bool{}
	changed := false
	for _, item := range inbounds {
		inb, ok := item.(map[string]any)
		if !ok {
			continue
		}
		portFloat, ok := inb["port"].(float64)
		if !ok {
			continue
		}
		port := int(portFloat)
		listen, _ := inb["listen"].(string)
		if listen == "" {
			listen = "127.0.0.1"
		}
		tag, _ := inb["tag"].(string)
		proto, _ := inb["protocol"].(string)
		checkUDP := false
		if proto == "socks" {
			if settings, ok := inb["settings"].(map[string]any); ok {
				if udp, ok := settings["udp"].(bool); ok && udp {
					checkUDP = true
				}
			}
		}
		actual := port
		if forceReassign || used[port] || !portAvailable(listen, port, checkUDP) {
			free, err := pickFreePort(listen, checkUDP, used)
			if err != nil {
				return nil, CorePorts{}, err
			}
			actual = free
			inb["port"] = actual
			changed = true
			fmt.Printf("inbound %s: port %d unavailable, using %d\n", tag, port, actual)
		}
		used[actual] = true
		switch {
		case tag == "socks-in" || (proto == "socks" && ports.Socks == 0):
			ports.Socks = actual
		case tag == "http-in" || (proto == "http" && ports.HTTP == 0):
			ports.HTTP = actual
		}
	}
	if !changed {
		return raw, ports, nil
	}
	out, err := json.Marshal(doc)
	if err != nil {
		return nil, CorePorts{}, err
	}
	return out, ports, nil
}

func (c *CoreManager) Start(raw []byte, statTags []string) (time.Time, error) {
	if _, err := BuildConfig(raw); err != nil {
		return time.Time{}, fmt.Errorf("invalid config: %w", err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	// Stop any running instance first so its previous ports are released before
	// we check whether the configured ports are available.
	c.stopLocked()

	var (
		inst  *core.Instance
		ports CorePorts
	)
	for attempt := range 2 {
		resolved, p, err := resolveInboundPorts(raw, attempt > 0)
		if err != nil {
			return time.Time{}, fmt.Errorf("failed to allocate local port: %w", err)
		}
		cfg, err := BuildConfig(resolved)
		if err != nil {
			return time.Time{}, fmt.Errorf("invalid config: %w", err)
		}
		cand, err := core.New(cfg)
		if err != nil {
			return time.Time{}, fmt.Errorf("failed to create core: %w", err)
		}
		if err := cand.Start(); err != nil {
			_ = cand.Close()
			if attempt == 0 && isBindError(err) {
				continue
			}
			return time.Time{}, fmt.Errorf("failed to start core: %w", err)
		}
		inst = cand
		ports = p
		break
	}
	c.inst = inst
	c.startedAt = time.Now()
	c.ports = ports
	if len(statTags) == 0 {
		statTags = []string{"proxy", "direct"}
	}
	c.tags = statTags
	c.stats = nil
	if f := inst.GetFeature(stats.ManagerType()); f != nil {
		if m, ok := f.(stats.Manager); ok {
			c.stats = m
		}
	}
	c.last = trafficSample{at: c.startedAt}
	c.stopTick = make(chan struct{})
	go c.tickLoop(c.stopTick)
	return c.startedAt, nil
}

func (c *CoreManager) Stop() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.stopLocked()
}

func (c *CoreManager) stopLocked() bool {
	if c.inst == nil {
		return false
	}
	close(c.stopTick)
	_ = c.inst.Close()
	c.inst = nil
	c.ports = CorePorts{}
	c.stats = nil
	resetDefaultLogger()
	return true
}

// resetDefaultLogger installs a warning-level process-wide logger. Xray's
// log handler is a singleton: without this, Xray's init-time default (which
// prints every debug message) or a closed instance's handler would be used
// by the throw-away latency-test instances.
func resetDefaultLogger() {
	xlog.ReplaceWithSeverityLogger(xlog.Severity_Warning)
}

func (c *CoreManager) Running() (bool, time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.inst != nil, c.startedAt
}

func (c *CoreManager) Ports() CorePorts {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ports
}

func (c *CoreManager) counter(name string) int64 {
	if c.stats == nil {
		return 0
	}
	if ctr := c.stats.GetCounter(name); ctr != nil {
		return ctr.Value()
	}
	return 0
}

// Stats returns the current traffic counters; it updates the rate sample.
func (c *CoreManager) Stats() TrafficStats {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.statsLocked()
}

func (c *CoreManager) statsLocked() TrafficStats {
	if c.inst == nil {
		return TrafficStats{}
	}
	now := time.Now()
	st := TrafficStats{Running: true, Uptime: int64(now.Sub(c.startedAt).Seconds()), ByTag: map[string][2]int64{}}
	for _, tag := range c.tags {
		up := c.counter("outbound>>>" + tag + ">>>traffic>>>uplink")
		down := c.counter("outbound>>>" + tag + ">>>traffic>>>downlink")
		st.ByTag[tag] = [2]int64{up, down}
		if tag == c.tags[0] {
			st.Up, st.Down = up, down
		}
	}
	if dt := now.Sub(c.last.at).Seconds(); dt > 0.5 {
		st.UpRate = max(0, int64(float64(st.Up-c.last.up)/dt))
		st.DownRate = max(0, int64(float64(st.Down-c.last.down)/dt))
		c.last = trafficSample{at: now, up: st.Up, down: st.Down, upRate: st.UpRate, downRate: st.DownRate}
	} else {
		st.UpRate, st.DownRate = c.last.upRate, c.last.downRate
	}
	return st
}

func (c *CoreManager) tickLoop(stop chan struct{}) {
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case <-t.C:
			c.mu.Lock()
			if c.inst == nil {
				c.mu.Unlock()
				return
			}
			st := c.statsLocked()
			c.mu.Unlock()
			if c.emit != nil {
				c.emit("stats", st)
			}
		}
	}
}
