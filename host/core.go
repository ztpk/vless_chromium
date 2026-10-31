package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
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

// CoreManager owns the single long-running Xray instance that serves the
// browser's proxy traffic.
type CoreManager struct {
	mu        sync.Mutex
	inst      *core.Instance
	startedAt time.Time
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

func (c *CoreManager) Start(raw []byte, statTags []string) (time.Time, error) {
	cfg, err := BuildConfig(raw)
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid config: %w", err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stopLocked()

	inst, err := core.New(cfg)
	if err != nil {
		return time.Time{}, fmt.Errorf("failed to create core: %w", err)
	}
	if err := inst.Start(); err != nil {
		_ = inst.Close()
		return time.Time{}, fmt.Errorf("failed to start core: %w", err)
	}
	c.inst = inst
	c.startedAt = time.Now()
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
