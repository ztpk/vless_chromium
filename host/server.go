package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"
	"sync"
	"time"

	"github.com/xtls/xray-core/core"
)

type Request struct {
	ID     int64           `json:"id"`
	Cmd    string          `json:"cmd"`
	Params json.RawMessage `json:"params"`
}

type Response struct {
	ID     int64  `json:"id"`
	OK     bool   `json:"ok"`
	Result any    `json:"result,omitempty"`
	Error  string `json:"error,omitempty"`
}

type Event struct {
	Event string `json:"event"`
	Data  any    `json:"data"`
}

type Server struct {
	msg     *Messenger
	core    *CoreManager
	logs    *LogCollector
	ctx     context.Context
	cancel  context.CancelFunc
	mu      sync.Mutex
	pending map[int64]context.CancelFunc
}

func NewServer(m *Messenger, logs *LogCollector) *Server {
	ctx, cancel := context.WithCancel(context.Background())
	s := &Server{msg: m, logs: logs, ctx: ctx, cancel: cancel, pending: map[int64]context.CancelFunc{}}
	s.core = NewCoreManager(s.Emit)
	return s
}

func (s *Server) Emit(event string, data any) {
	_ = s.msg.Send(Event{Event: event, Data: data})
}

// Serve processes requests until the browser closes the pipe.
func (s *Server) Serve() error {
	defer s.cancel()
	defer s.core.Stop()
	for {
		raw, err := s.msg.Read()
		if err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil
			}
			return err
		}
		var req Request
		if err := json.Unmarshal(raw, &req); err != nil {
			s.reply(Response{ID: 0, Error: "bad request: " + err.Error()})
			continue
		}
		go s.handle(req)
	}
}

func (s *Server) reply(r Response) {
	if err := s.msg.Send(r); err != nil {
		fmt.Fprintln(os.Stderr, "send failed:", err)
	}
}

func (s *Server) handle(req Request) {
	defer func() {
		if r := recover(); r != nil {
			s.reply(Response{ID: req.ID, Error: fmt.Sprintf("internal error: %v", r)})
		}
	}()
	ctx, cancel := context.WithCancel(s.ctx)
	s.mu.Lock()
	s.pending[req.ID] = cancel
	s.mu.Unlock()
	defer func() {
		cancel()
		s.mu.Lock()
		delete(s.pending, req.ID)
		s.mu.Unlock()
	}()
	result, err := s.dispatch(ctx, req)
	resp := Response{ID: req.ID, OK: err == nil, Result: result}
	if err != nil {
		resp.Error = err.Error()
	}
	s.reply(resp)
}

func decode[T any](raw json.RawMessage) (T, error) {
	var v T
	if len(raw) == 0 || string(raw) == "null" {
		return v, nil
	}
	err := json.Unmarshal(raw, &v)
	return v, err
}

func (s *Server) dispatch(ctx context.Context, req Request) (any, error) {
	switch req.Cmd {
	case "hello", "version":
		running, startedAt := s.core.Running()
		ports := s.core.Ports()
		return map[string]any{
			"version":     hostVersion,
			"xrayVersion": core.Version(),
			"os":          runtime.GOOS,
			"arch":        runtime.GOARCH,
			"dataDir":     dataDir(),
			"assetDir":    assetDir(),
			"pid":         os.Getpid(),
			"running":     running,
			"startedAt":   unixMilli(startedAt),
			"socksPort":   ports.Socks,
			"httpPort":    ports.HTTP,
			"geo":         geoInfo(),
		}, nil

	case "start":
		p, err := decode[struct {
			Config   json.RawMessage `json:"config"`
			StatTags []string        `json:"statTags"`
		}](req.Params)
		if err != nil {
			return nil, err
		}
		raw, err := configBytes(p.Config)
		if err != nil {
			return nil, err
		}
		startedAt, err := s.core.Start(raw, p.StatTags)
		if err != nil {
			return nil, err
		}
		ports := s.core.Ports()
		return map[string]any{
			"startedAt": startedAt.UnixMilli(),
			"socksPort": ports.Socks,
			"httpPort":  ports.HTTP,
		}, nil

	case "stop":
		return map[string]any{"stopped": s.core.Stop()}, nil

	case "status":
		running, startedAt := s.core.Running()
		ports := s.core.Ports()
		return map[string]any{
			"running":   running,
			"startedAt": unixMilli(startedAt),
			"socksPort": ports.Socks,
			"httpPort":  ports.HTTP,
			"stats":     s.core.Stats(),
		}, nil

	case "validate":
		p, err := decode[struct {
			Config json.RawMessage `json:"config"`
		}](req.Params)
		if err != nil {
			return nil, err
		}
		raw, err := configBytes(p.Config)
		if err != nil {
			return nil, err
		}
		if _, err := BuildConfig(raw); err != nil {
			return nil, err
		}
		return map[string]any{"valid": true}, nil

	case "ping":
		p, err := decode[PingParams](req.Params)
		if err != nil {
			return nil, err
		}
		results := runPings(ctx, p, func(r PingResult) {
			s.Emit("ping", map[string]any{"requestId": req.ID, "result": r})
		})
		return map[string]any{"results": results}, nil

	case "cancel":
		p, err := decode[struct {
			ID int64 `json:"id"`
		}](req.Params)
		if err != nil {
			return nil, err
		}
		s.mu.Lock()
		c, ok := s.pending[p.ID]
		s.mu.Unlock()
		if ok {
			c()
		}
		return map[string]any{"cancelled": ok}, nil

	case "fetch":
		p, err := decode[FetchParams](req.Params)
		if err != nil {
			return nil, err
		}
		return doFetch(ctx, p)

	case "qr_decode":
		p, err := decode[struct {
			Image string `json:"image"`
		}](req.Params)
		if err != nil {
			return nil, err
		}
		texts, err := qrDecode(p.Image)
		if err != nil {
			return nil, err
		}
		return map[string]any{"texts": texts}, nil

	case "qr_encode":
		p, err := decode[struct {
			Text string `json:"text"`
			Size int    `json:"size"`
		}](req.Params)
		if err != nil {
			return nil, err
		}
		png, err := qrEncode(p.Text, p.Size)
		if err != nil {
			return nil, err
		}
		return map[string]any{"png": png}, nil

	case "geo_info":
		return map[string]any{"files": geoInfo(), "dir": assetDir()}, nil

	case "geo_update":
		p, err := decode[GeoUpdateParams](req.Params)
		if err != nil {
			return nil, err
		}
		files, err := geoUpdate(ctx, p)
		if err != nil {
			return nil, err
		}
		return map[string]any{"files": files, "dir": assetDir()}, nil

	case "logs":
		return map[string]any{"lines": s.logs.Snapshot()}, nil

	case "logs_clear":
		s.logs.Clear()
		return map[string]any{"cleared": true}, nil

	case "exit":
		go func() {
			time.Sleep(100 * time.Millisecond)
			s.core.Stop()
			os.Exit(0)
		}()
		return map[string]any{"exiting": true}, nil
	}
	return nil, fmt.Errorf("unknown command %q", req.Cmd)
}

func unixMilli(t time.Time) int64 {
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}
