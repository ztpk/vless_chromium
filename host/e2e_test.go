package main

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/xtls/xray-core/core"
)

const testUUID = "b831381d-6324-4d53-ad4f-8cda48b30811"

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

func x25519Keys(t *testing.T) (priv, pub string) {
	t.Helper()
	k, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	enc := base64.RawURLEncoding
	return enc.EncodeToString(k.Bytes()), enc.EncodeToString(k.PublicKey().Bytes())
}

type realityServer struct {
	inst      *core.Instance
	port      int
	publicKey string
	shortID   string
	sni       string
}

// startRealityServer runs an Xray VLESS+REALITY server. The REALITY "target"
// is a local TLS 1.3 server. Every proxied connection is redirected to
// redirectTo, so a client can reach the unresolvable name "secret.test" only
// through the tunnel.
func startRealityServer(t *testing.T, flow, redirectTo string) *realityServer {
	t.Helper()
	target := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "camouflage")
	}))
	// Like most real websites, offer plain X25519 (REALITY mirrors the
	// target's ServerHello).
	target.TLS = &tls.Config{CurvePreferences: []tls.CurveID{tls.X25519}, MinVersion: tls.VersionTLS13}
	target.StartTLS()
	t.Cleanup(target.Close)

	priv, pub := x25519Keys(t)
	port := freePort(t)
	cfg := map[string]any{
		"log": map[string]any{"loglevel": "warning"},
		"inbounds": []any{map[string]any{
			"listen":   "127.0.0.1",
			"port":     port,
			"protocol": "vless",
			"settings": map[string]any{
				"clients":    []any{map[string]any{"id": testUUID, "flow": flow}},
				"decryption": "none",
			},
			"streamSettings": map[string]any{
				"network":  "tcp",
				"security": "reality",
				"realitySettings": map[string]any{
					"target":      target.Listener.Addr().String(),
					"serverNames": []string{"www.example.test"},
					"privateKey":  priv,
					"shortIds":    []string{"", "0123abcd"},
				},
			},
		}},
		"outbounds": []any{map[string]any{"protocol": "freedom", "settings": map[string]any{"redirect": redirectTo}}},
	}
	raw, _ := json.Marshal(cfg)
	c, err := BuildConfig(raw)
	if err != nil {
		t.Fatal(err)
	}
	stripLogApp(c)
	inst, err := core.New(c)
	if err != nil {
		t.Fatal(err)
	}
	if err := inst.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { inst.Close() })
	return &realityServer{inst: inst, port: port, publicKey: pub, shortID: "0123abcd", sni: "www.example.test"}
}

func (s *realityServer) clientOutbound(flow string) map[string]any {
	return map[string]any{
		"tag":      "proxy",
		"protocol": "vless",
		"settings": map[string]any{
			"address": "127.0.0.1", "port": s.port, "id": testUUID, "flow": flow, "encryption": "none",
		},
		"streamSettings": map[string]any{
			"network":  "tcp",
			"security": "reality",
			"realitySettings": map[string]any{
				"serverName": s.sni, "fingerprint": "chrome", "publicKey": s.publicKey, "shortId": s.shortID, "spiderX": "/",
			},
		},
	}
}

func startSecretHTTP(t *testing.T) int {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/generate_204" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		fmt.Fprintf(w, "hello from %s", r.Host)
	}))
	t.Cleanup(srv.Close)
	return srv.Listener.Addr().(*net.TCPAddr).Port
}

func TestRealityEndToEnd(t *testing.T) {
	flow := "xtls-rprx-vision"
	webPort := startSecretHTTP(t)
	srv := startRealityServer(t, flow, fmt.Sprintf("127.0.0.1:%d", webPort))
	socksPort := freePort(t)

	clientCfg := map[string]any{
		"log": map[string]any{"loglevel": "warning"},
		"inbounds": []any{map[string]any{
			"tag": "socks-in", "listen": "127.0.0.1", "port": socksPort, "protocol": "socks",
			"settings": map[string]any{"udp": true, "auth": "noauth"},
		}},
		"outbounds": []any{srv.clientOutbound(flow), map[string]any{"tag": "direct", "protocol": "freedom"}},
		"stats":     map[string]any{},
		"policy":    map[string]any{"system": map[string]any{"statsOutboundUplink": true, "statsOutboundDownlink": true}},
	}
	raw, _ := json.Marshal(clientCfg)

	var events []string
	cm := NewCoreManager(func(e string, _ any) { events = append(events, e) })
	if _, err := cm.Start(raw, nil); err != nil {
		t.Fatal(err)
	}
	defer cm.Stop()

	res, err := doFetch(context.Background(), FetchParams{
		URL:       fmt.Sprintf("http://secret.test:%d/hi", webPort),
		Proxy:     fmt.Sprintf("socks5://127.0.0.1:%d", socksPort),
		TimeoutMs: 10000,
	})
	if err != nil {
		t.Fatalf("fetch through REALITY tunnel failed: %v", err)
	}
	if res.Status != 200 || !strings.Contains(res.Body, "hello from secret.test") {
		t.Fatalf("unexpected response %d %q", res.Status, res.Body)
	}
	st := cm.Stats()
	if !st.Running || st.Down <= 0 || st.Up <= 0 {
		t.Fatalf("traffic counters not updated: %+v", st)
	}

	// Real-delay test through a throw-away instance (no inbounds).
	ob, _ := json.Marshal(srv.clientOutbound(flow))
	results := runPings(context.Background(), PingParams{
		Mode:    "real",
		URL:     fmt.Sprintf("http://secret.test:%d/generate_204", webPort),
		Targets: []PingTarget{{ID: "a", Outbounds: []json.RawMessage{ob}}},
	}, nil)
	if results[0].Ms <= 0 {
		t.Fatalf("real delay failed: %+v", results[0])
	}

	// A wrong public key must fail the real-delay test.
	bad := srv.clientOutbound(flow)
	_, wrongPub := x25519Keys(t)
	bad["streamSettings"].(map[string]any)["realitySettings"].(map[string]any)["publicKey"] = wrongPub
	badRaw, _ := json.Marshal(bad)
	results = runPings(context.Background(), PingParams{
		Mode: "real", TimeoutMs: 3000,
		URL:     fmt.Sprintf("http://secret.test:%d/generate_204", webPort),
		Targets: []PingTarget{{ID: "b", Outbounds: []json.RawMessage{badRaw}}},
	}, nil)
	if results[0].Ms != -1 {
		t.Fatalf("expected failure with wrong key, got %+v", results[0])
	}

	// TCP ping to the server port.
	results = runPings(context.Background(), PingParams{Targets: []PingTarget{{ID: "c", Address: "127.0.0.1", Port: srv.port}}}, nil)
	if results[0].Ms <= 0 {
		t.Fatalf("tcp ping failed: %+v", results[0])
	}
}

func TestMessengerRoundTripAndChunking(t *testing.T) {
	var buf bytes.Buffer
	m := NewMessenger(nil, &buf)
	small := map[string]any{"id": 1, "ok": true}
	if err := m.Send(small); err != nil {
		t.Fatal(err)
	}
	big := strings.Repeat("ж\"\\x", 400000) // > 1 MB, multi-byte + escapes
	if err := m.Send(map[string]any{"id": 2, "result": big}); err != nil {
		t.Fatal(err)
	}
	r := NewMessenger(&buf, nil)
	first, err := r.Read()
	if err != nil || !strings.Contains(string(first), `"ok":true`) {
		t.Fatalf("bad first frame: %s %v", first, err)
	}
	var joined strings.Builder
	total := -1
	for i := 0; ; i++ {
		frame, err := r.Read()
		if err != nil {
			t.Fatal(err)
		}
		if len(frame) > maxOutgoingFrame {
			t.Fatalf("frame %d too large: %d", i, len(frame))
		}
		var cf chunkFrame
		if err := json.Unmarshal(frame, &cf); err != nil {
			t.Fatal(err)
		}
		if cf.Chunk.Index != i {
			t.Fatalf("chunk order: %d != %d", cf.Chunk.Index, i)
		}
		total = cf.Chunk.Total
		joined.WriteString(cf.Chunk.Data)
		if i == total-1 {
			break
		}
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(joined.String()), &out); err != nil {
		t.Fatal(err)
	}
	if out["result"] != big {
		t.Fatal("reassembled payload differs")
	}
}

func TestQRRoundTrip(t *testing.T) {
	link := "vless://" + testUUID + "@example.com:443?security=reality&pbk=abc#test"
	png, err := qrEncode(link, 300)
	if err != nil {
		t.Fatal(err)
	}
	texts, err := qrDecode("data:image/png;base64," + png)
	if err != nil {
		t.Fatal(err)
	}
	if len(texts) != 1 || texts[0] != link {
		t.Fatalf("got %v", texts)
	}
}

// TestGeneratedConfigs validates configs produced by the extension's config
// builder (see tests/gen-configs.mjs) against the real Xray config loader.
func TestGeneratedConfigs(t *testing.T) {
	files, _ := filepath.Glob(filepath.Join("testdata", "generated", "*.json"))
	if len(files) == 0 {
		t.Skip("no generated configs; run: node tests/gen-configs.mjs")
	}
	geoDir := os.Getenv("XRAY_LOCATION_ASSET")
	_, errIP := os.Stat(filepath.Join(geoDir, "geoip.dat"))
	_, errSite := os.Stat(filepath.Join(geoDir, "geosite.dat"))
	haveGeo := geoDir != "" && errIP == nil && errSite == nil
	for _, f := range files {
		if strings.HasPrefix(filepath.Base(f), "geo-") && !haveGeo {
			t.Logf("skip %s: set XRAY_LOCATION_ASSET to a folder with geoip.dat and geosite.dat", filepath.Base(f))
			continue
		}
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		cfg, err := BuildConfig(raw)
		if err != nil {
			t.Errorf("%s: %v", filepath.Base(f), err)
			continue
		}
		stripLogApp(cfg)
		inst, err := core.New(cfg)
		if err != nil {
			t.Errorf("%s: core.New: %v", filepath.Base(f), err)
			continue
		}
		inst.Close()
	}
}

func TestNativeServerProtocol(t *testing.T) {
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	srv := NewServer(NewMessenger(inR, outW), NewLogCollector(nil))
	done := make(chan error, 1)
	go func() { done <- srv.Serve() }()

	client := NewMessenger(outR, inW)
	send := func(v any) {
		b, _ := json.Marshal(v)
		go func() { _ = NewMessenger(nil, inW).writeFrame(b) }()
	}
	_ = client
	send(map[string]any{"id": 7, "cmd": "hello"})
	reader := NewMessenger(outR, nil)
	deadline := time.After(5 * time.Second)
	for {
		select {
		case <-deadline:
			t.Fatal("timeout waiting for hello")
		default:
		}
		frame, err := reader.Read()
		if err != nil {
			t.Fatal(err)
		}
		var resp Response
		_ = json.Unmarshal(frame, &resp)
		if resp.ID == 7 {
			if !resp.OK {
				t.Fatalf("hello failed: %s", resp.Error)
			}
			break
		}
	}
	inW.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("server did not exit on EOF")
	}
}

func TestCoreStartPortFallback(t *testing.T) {
	busySocks, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busySocks.Close()
	socksPort := busySocks.Addr().(*net.TCPAddr).Port

	busyHTTP, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busyHTTP.Close()
	httpPort := busyHTTP.Addr().(*net.TCPAddr).Port

	cfg := map[string]any{
		"log": map[string]any{"loglevel": "warning"},
		"inbounds": []any{
			map[string]any{
				"tag": "socks-in", "listen": "127.0.0.1", "port": socksPort, "protocol": "socks",
				"settings": map[string]any{"auth": "noauth", "udp": true},
			},
			map[string]any{
				"tag": "http-in", "listen": "127.0.0.1", "port": httpPort, "protocol": "http",
				"settings": map[string]any{},
			},
		},
		"outbounds": []any{
			map[string]any{"tag": "proxy", "protocol": "freedom"},
			map[string]any{"tag": "direct", "protocol": "freedom"},
		},
	}
	raw, _ := json.Marshal(cfg)

	cm := NewCoreManager(nil)
	defer cm.Stop()
	if _, err := cm.Start(raw, nil); err != nil {
		t.Fatalf("Start should fall back when ports are busy: %v", err)
	}
	ports := cm.Ports()
	if ports.Socks == 0 || ports.Socks == socksPort {
		t.Fatalf("expected fallback socksPort != %d, got %d", socksPort, ports.Socks)
	}
	if ports.HTTP == 0 || ports.HTTP == httpPort || ports.HTTP == ports.Socks {
		t.Fatalf("expected distinct fallback httpPort != %d, got %d", httpPort, ports.HTTP)
	}
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", ports.Socks), 2*time.Second)
	if err != nil {
		t.Fatalf("fallback socks port %d not reachable: %v", ports.Socks, err)
	}
	conn.Close()
}
