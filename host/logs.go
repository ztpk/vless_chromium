package main

import (
	"bufio"
	"io"
	"strings"
	"sync"
	"time"
)

// LogCollector receives everything Xray (and the host itself) prints, keeps a
// ring buffer of recent lines and forwards new lines to the extension in
// small batches so a chatty access log cannot flood the native port.

const (
	logRingSize     = 1500
	logBatchMax     = 300
	logFlushEvery   = 300 * time.Millisecond
	logMaxLineBytes = 4096
)

type LogLine struct {
	T    int64  `json:"t"` // unix millis
	Text string `json:"text"`
}

type LogCollector struct {
	mu      sync.Mutex
	ring    []LogLine
	next    int
	full    bool
	pending []LogLine
	dropped int
	emit    func(event string, data any)
}

func NewLogCollector(emit func(string, any)) *LogCollector {
	lc := &LogCollector{ring: make([]LogLine, logRingSize), emit: emit}
	go lc.flushLoop()
	return lc
}

func (lc *LogCollector) Consume(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		lc.Add(sc.Text())
	}
}

func (lc *LogCollector) Add(text string) {
	text = strings.TrimRight(text, "\r\n")
	if text == "" {
		return
	}
	if len(text) > logMaxLineBytes {
		text = text[:logMaxLineBytes] + "…"
	}
	line := LogLine{T: time.Now().UnixMilli(), Text: text}
	lc.mu.Lock()
	lc.ring[lc.next] = line
	lc.next = (lc.next + 1) % len(lc.ring)
	if lc.next == 0 {
		lc.full = true
	}
	if len(lc.pending) < logBatchMax {
		lc.pending = append(lc.pending, line)
	} else {
		lc.dropped++
	}
	lc.mu.Unlock()
}

func (lc *LogCollector) Snapshot() []LogLine {
	lc.mu.Lock()
	defer lc.mu.Unlock()
	var out []LogLine
	if lc.full {
		out = append(out, lc.ring[lc.next:]...)
	}
	out = append(out, lc.ring[:lc.next]...)
	return out
}

func (lc *LogCollector) Clear() {
	lc.mu.Lock()
	defer lc.mu.Unlock()
	lc.next = 0
	lc.full = false
	lc.pending = nil
	lc.dropped = 0
}

func (lc *LogCollector) flushLoop() {
	t := time.NewTicker(logFlushEvery)
	defer t.Stop()
	for range t.C {
		lc.mu.Lock()
		lines := lc.pending
		dropped := lc.dropped
		lc.pending = nil
		lc.dropped = 0
		lc.mu.Unlock()
		if len(lines) == 0 && dropped == 0 {
			continue
		}
		if lc.emit != nil {
			lc.emit("log", map[string]any{"lines": lines, "dropped": dropped})
		}
	}
}
