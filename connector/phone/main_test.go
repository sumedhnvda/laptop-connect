package main

import (
	"cmp"
	"fmt"
	"io"
	"math/rand"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"os"
	"strings"
	"sync"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	"tailscale.com/types/views"
	"testing"
	"testing/fstest"
)

func TestDiscoveryProperties(t *testing.T) {
	r := rand.New(rand.NewSource(42))
	for trial := 0; trial < 200; trial++ {
		selfUser := tailcfg.UserID(r.Intn(3))
		selfTagged := r.Intn(5) == 0
		var selfTags *views.Slice[string]
		if selfTagged {
			s := views.SliceOf([]string{"tag:x"})
			selfTags = &s
		}
		peers := map[key.NodePublic]*ipnstate.PeerStatus{}
		for i := 0; i < 8; i++ {
			var k key.NodePublic
			_ = k.UnmarshalText([]byte(fmt.Sprintf("nodekey:%064x", trial*16+i+1)))
			hosts := []string{"laptop-connect", "laptop-connect-phone", "other-box"}
			var ips []netip.Addr
			if r.Intn(4) != 0 {
				ips = []netip.Addr{netip.MustParseAddr(fmt.Sprintf("100.64.%d.%d", trial%250, i+1))}
			}
			var tags *views.Slice[string]
			if r.Intn(4) == 0 {
				s := views.SliceOf([]string{"tag:srv"})
				tags = &s
			}
			peers[k] = &ipnstate.PeerStatus{
				ID:           tailcfg.StableNodeID(fmt.Sprintf("id-%d", i)),
				HostName:     hosts[r.Intn(len(hosts))],
				DNSName:      fmt.Sprintf("lap-%d.tail.ts.net.", r.Intn(5)),
				UserID:       tailcfg.UserID(r.Intn(3)),
				Online:       r.Intn(2) == 0,
				Tags:         tags,
				TailscaleIPs: ips,
			}
		}
		st := &ipnstate.Status{
			Self: &ipnstate.PeerStatus{UserID: selfUser, Tags: selfTags},
			Peer: peers,
		}
		got := available(st)
		if selfUser == 0 || selfTagged {
			if len(got) != 0 {
				t.Fatalf("trial %d: expected empty list for selfUser=%d tagged=%v, got %d", trial, selfUser, selfTagged, len(got))
			}
			continue
		}
		for i, lap := range got {
			if lap.ID == "" || !strings.HasSuffix(lap.addr, ":42733") {
				t.Fatalf("invalid laptop entry: %+v", lap)
			}
			if i > 0 {
				prev := got[i-1]
				if !prev.Online && lap.Online {
					t.Fatalf("online peer sorted after offline peer: %+v then %+v", prev, lap)
				}
				if prev.Online == lap.Online && prev.Name > lap.Name {
					t.Fatalf("results not sorted: %q > %q", prev.Name, lap.Name)
				}
			}
		}
	}
}

func TestCookieCacheConcurrencyAndAtomicity(t *testing.T) {
	c := &client{dir: t.TempDir()}
	var wg sync.WaitGroup
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			target := fmt.Sprintf("node-%d", id%4)
			for i := 0; i < 40; i++ {
				tok := fmt.Sprintf("tok-%d-%d-%s", id, i, strings.Repeat("x", 24))
				if err := c.setSavedCookie(target, tok); err != nil {
					t.Errorf("setSavedCookie failed: %v", err)
					return
				}
				got := c.getSavedCookie(target)
				if got != "" && !strings.HasPrefix(got, "tok-") {
					t.Errorf("torn cookie read: %q", got)
					return
				}
			}
		}(g)
	}
	wg.Wait()
	if err := c.setSavedCookie("node-0", ""); err != nil {
		t.Fatal(err)
	}
	if got := c.getSavedCookie("node-0"); got != "" {
		t.Fatalf("expected cleared cookie, got %q", got)
	}
}

func TestHandlerSecurityInvariants(t *testing.T) {
	c := &client{phase: "idle", targets: []laptop{}}
	fs := fstest.MapFS{
		"index.html":        &fstest.MapFile{Data: []byte("<html></html>")},
		"chunk-ABCD1234.js": &fstest.MapFile{Data: []byte("console.log(1)")},
	}
	h := c.handler("127.0.0.1:6543", "secret-proof", fs)

	// Disallowed HTTP method (DELETE) must return 403
	req := httptest.NewRequest("DELETE", "http://127.0.0.1:6543/native/status", nil)
	req.AddCookie(&http.Cookie{Name: "lc_android", Value: "secret-proof"})
	res := httptest.NewRecorder()
	h.ServeHTTP(res, req)
	if res.Code != 403 {
		t.Fatalf("DELETE got %d, want 403", res.Code)
	}

	// RFC Content-Type with charset=utf-8 must be accepted
	req2 := httptest.NewRequest("POST", "http://127.0.0.1:6543/native/select", strings.NewReader(`{"id":""}`))
	req2.Header.Set("Origin", "http://127.0.0.1:6543")
	req2.Header.Set("Content-Type", "application/json; charset=utf-8")
	req2.AddCookie(&http.Cookie{Name: "lc_android", Value: "secret-proof"})
	res2 := httptest.NewRecorder()
	h.ServeHTTP(res2, req2)
	if res2.Code != 200 {
		t.Fatalf("POST charset=utf-8 got %d, want 200", res2.Code)
	}

	// Hashed static bundle gets immutable cache; index.html stays no-store
	req3 := httptest.NewRequest("GET", "http://127.0.0.1:6543/chunk-ABCD1234.js", nil)
	req3.AddCookie(&http.Cookie{Name: "lc_android", Value: "secret-proof"})
	res3 := httptest.NewRecorder()
	h.ServeHTTP(res3, req3)
	if !strings.Contains(res3.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable cache-control, got %q", res3.Header().Get("Cache-Control"))
	}

	// /native/status?wake=1 returns 200 and updates lastWake timestamp
	req4 := httptest.NewRequest("GET", "http://127.0.0.1:6543/native/status?wake=1", nil)
	req4.AddCookie(&http.Cookie{Name: "lc_android", Value: "secret-proof"})
	res4 := httptest.NewRecorder()
	h.ServeHTTP(res4, req4)
	if res4.Code != 200 || c.lastWake.Load() == 0 {
		t.Fatalf("wake status got %d, lastWake=%d", res4.Code, c.lastWake.Load())
	}

	// IPv4 address is preferred over IPv6 in available()
	p := &ipnstate.PeerStatus{
		ID: "v4pref", HostName: "laptop-connect", UserID: 1, Online: true,
		TailscaleIPs: []netip.Addr{netip.MustParseAddr("fd7a:115c:a1e0::1"), netip.MustParseAddr("100.64.1.9")},
	}
	got := available(&ipnstate.Status{Self: &ipnstate.PeerStatus{UserID: 1}, Peer: map[key.NodePublic]*ipnstate.PeerStatus{{}: p}})
	if len(got) != 1 || got[0].addr != "100.64.1.9:42733" {
		t.Fatalf("expected IPv4 addr 100.64.1.9:42733, got %+v", got)
	}
}

func TestUploadAndMkdirTargetGuard(t *testing.T) {
	var seenTargetHeader string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenTargetHeader = r.Header.Get("X-LC-Target")
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"ok":true}`))
	}))
	defer upstream.Close()
	addr := strings.TrimPrefix(upstream.URL, "http://")

	c := &client{
		dir:       t.TempDir(),
		phase:     "ready",
		selected:  "lap-A",
		transport: http.DefaultTransport,
		targets:   []laptop{{ID: "lap-A", Name: "laptop-a", Online: true, addr: addr}, {ID: "lap-B", Name: "laptop-b", Online: true, addr: addr}},
	}
	h := c.handler("127.0.0.1:6543", "proof-123", fstest.MapFS{})

	send := func(path, contentType, targetHeader string) int {
		req := httptest.NewRequest("POST", "http://127.0.0.1:6543"+path, strings.NewReader("payload"))
		req.Header.Set("Origin", "http://127.0.0.1:6543")
		req.Header.Set("Content-Type", contentType)
		if targetHeader != "" {
			req.Header.Set("X-LC-Target", targetHeader)
		}
		req.AddCookie(&http.Cookie{Name: "lc_android", Value: "proof-123"})
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		return res.Code
	}

	// Content-Type enforcement: /api/upload requires application/octet-stream; /api/mkdir requires application/json
	if code := send("/api/upload?path=0&name=a.txt", "application/json", "lap-A"); code != 403 {
		t.Fatalf("/api/upload with JSON content-type got %d, want 403", code)
	}
	if code := send("/api/mkdir?path=0", "application/octet-stream", "lap-A"); code != 403 {
		t.Fatalf("/api/mkdir with octet-stream got %d, want 403", code)
	}

	// Cross-laptop X-LC-Target guard: missing or mismatched target MUST return 409 Conflict
	if code := send("/api/upload?path=0&name=a.txt", "application/octet-stream", ""); code != 409 {
		t.Fatalf("/api/upload without X-LC-Target got %d, want 409", code)
	}
	if code := send("/api/upload?path=0&name=a.txt", "application/octet-stream", "lap-B"); code != 409 {
		t.Fatalf("/api/upload with wrong X-LC-Target got %d, want 409", code)
	}
	if code := send("/api/mkdir?path=0", "application/json", "lap-B"); code != 409 {
		t.Fatalf("/api/mkdir with wrong X-LC-Target got %d, want 409", code)
	}

	// Matching X-LC-Target MUST proxy with 200 AND strip X-LC-Target before forwarding upstream
	seenTargetHeader = "sentinel"
	if code := send("/api/upload?path=0&name=a.txt", "application/octet-stream", "lap-A"); code != 200 {
		t.Fatalf("/api/upload with matching X-LC-Target got %d, want 200", code)
	}
	if seenTargetHeader != "" {
		t.Fatalf("X-LC-Target header leaked upstream: %q", seenTargetHeader)
	}
	seenTargetHeader = "sentinel"
	if code := send("/api/mkdir?path=0", "application/json", "lap-A"); code != 200 {
		t.Fatalf("/api/mkdir with matching X-LC-Target got %d, want 200", code)
	}
	if seenTargetHeader != "" {
		t.Fatalf("X-LC-Target header leaked upstream on mkdir: %q", seenTargetHeader)
	}
}

func TestWakeThrottleAndProxyBufferPool(t *testing.T) {
	// 1. wake() coalesces non-forced calls within 5s and forced calls within 1s
	c := &client{dir: t.TempDir(), phase: "ready"}
	c.wake(false)
	first := c.lastWake.Load()
	if first == 0 {
		t.Fatal("expected first wake to record timestamp")
	}
	// Backdate 2s: still inside 5s non-forced window (coalesced), outside 1s forced window (fires)
	c.lastWake.Store(first - 2000)
	c.wake(false)
	if got := c.lastWake.Load(); got != first-2000 {
		t.Fatalf("expected non-forced wake within 5s to coalesce: want=%d got=%d", first-2000, got)
	}
	c.wake(true)
	if got := c.lastWake.Load(); got <= first-2000 {
		t.Fatalf("expected forced wake after 1s to fire: before=%d after=%d", first-2000, got)
	}

	// 2. getProxy() reuses one ReverseProxy with a 256 KB BufferPool under concurrent 512 KB transfers
	payload := strings.Repeat("0123456789abcdef", 32*1024) // 512 KB
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(payload))
	}))
	defer upstream.Close()
	c.selected = "lap-1"
	c.transport = http.DefaultTransport
	c.targets = []laptop{{ID: "lap-1", Name: "lap", Online: true, addr: strings.TrimPrefix(upstream.URL, "http://")}}

	p1 := c.getProxy(c.transport)
	p2 := c.getProxy(c.transport)
	if p1 != p2 {
		t.Fatal("expected getProxy to reuse ReverseProxy instance for same transport")
	}
	if p1.BufferPool == nil || len(p1.BufferPool.Get()) != 256*1024 {
		t.Fatalf("expected 256 KB BufferPool on ReverseProxy")
	}

	h := c.handler("127.0.0.1:6543", "proof", fstest.MapFS{})
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest("GET", "http://127.0.0.1:6543/api/file?path=0/big", nil)
			req.AddCookie(&http.Cookie{Name: "lc_android", Value: "proof"})
			res := httptest.NewRecorder()
			h.ServeHTTP(res, req)
			if res.Code != 200 || res.Body.Len() != len(payload) {
				t.Errorf("concurrent proxied transfer failed: code=%d len=%d", res.Code, res.Body.Len())
			}
		}()
	}
	wg.Wait()
}

func TestDiscovery(t *testing.T) {
	p := &ipnstate.PeerStatus{ID: "test", HostName: "laptop-connect", UserID: 1, TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.2")}}
	status := &ipnstate.Status{Self: &ipnstate.PeerStatus{UserID: 1}, Peer: map[key.NodePublic]*ipnstate.PeerStatus{{}: p}}
	if list := available(status); len(list) != 1 || list[0].addr != "100.64.0.2:42733" {
		t.Fatal("expected one laptop")
	}
	p.UserID = 2
	if len(available(status)) > 0 {
		t.Fatal("another account")
	}
	p.UserID = 1
	p.HostName = "laptop-connect-phone"
	if len(available(status)) > 0 {
		t.Fatal("phone listed as a laptop")
	}
}

func TestLocalUI(t *testing.T) {
	c := &client{phase: "idle"}
	h := c.handler("127.0.0.1:6543", "test-proof", fstest.MapFS{})
	for _, tc := range []struct {
		proof, origin string
		want          int
	}{
		{"", "http://127.0.0.1:6543", 403}, {"test-proof", "http://example.invalid", 403}, {"test-proof", "http://127.0.0.1:6543", 400},
	} {
		req := httptest.NewRequest("POST", "http://127.0.0.1:6543/native/select", nil)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", tc.origin)
		req.AddCookie(&http.Cookie{Name: "lc_android", Value: tc.proof})
		res := httptest.NewRecorder()
		h.ServeHTTP(res, req)
		if res.Code != tc.want {
			t.Fatalf("got %d", res.Code)
		}
	}
}

func TestBundleETagAndNotModified(t *testing.T) {
	c := &client{phase: "idle"}
	assets := fstest.MapFS{
		"index.html":        {Data: []byte("<!doctype html>")},
		"app.js":            {Data: []byte("console.log('foldway')")},
		"app.css":           {Data: []byte("body{margin:0}")},
		"chunk-ABCD1234.js": {Data: []byte("export const x = 1;")},
	}
	h := c.handler("127.0.0.1:6543", "proof", assets)

	req1 := httptest.NewRequest("GET", "http://127.0.0.1:6543/app.js", nil)
	req1.AddCookie(&http.Cookie{Name: "lc_android", Value: "proof"})
	res1 := httptest.NewRecorder()
	h.ServeHTTP(res1, req1)
	if res1.Code != 200 || res1.Header().Get("ETag") == "" || res1.Header().Get("Cache-Control") != "private, no-cache" {
		t.Fatalf("unexpected first app.js response: code=%d etag=%q cc=%q", res1.Code, res1.Header().Get("ETag"), res1.Header().Get("Cache-Control"))
	}

	req2 := httptest.NewRequest("GET", "http://127.0.0.1:6543/app.js", nil)
	req2.AddCookie(&http.Cookie{Name: "lc_android", Value: "proof"})
	req2.Header.Set("If-None-Match", res1.Header().Get("ETag"))
	res2 := httptest.NewRecorder()
	h.ServeHTTP(res2, req2)
	if res2.Code != http.StatusNotModified || res2.Body.Len() != 0 {
		t.Fatalf("expected 304 Not Modified on matching ETag, got code=%d body=%d", res2.Code, res2.Body.Len())
	}

	req3 := httptest.NewRequest("GET", "http://127.0.0.1:6543/chunk-ABCD1234.js", nil)
	req3.AddCookie(&http.Cookie{Name: "lc_android", Value: "proof"})
	res3 := httptest.NewRecorder()
	h.ServeHTTP(res3, req3)
	if res3.Code != 200 || !strings.Contains(res3.Header().Get("Cache-Control"), "immutable") {
		t.Fatalf("expected immutable Cache-Control on hashed chunk, got %q", res3.Header().Get("Cache-Control"))
	}
}

type localTransport struct{ peer string }

func (l localTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r.Header.Set("X-LC-Device", l.peer)
	return http.DefaultTransport.RoundTrip(r)
}

// Used only by the local end-to-end test. Simulates an enrolled peer and
// replaces the network hop with loopback, running the actual phone HTTP bridge.
func TestPhoneHarness(t *testing.T) {
	addr := os.Getenv("LC_TEST_LAPTOP")
	if addr == "" {
		t.Skip("run tests/setup.mjs")
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil || host != "127.0.0.1" {
		t.Fatal("local tests only")
	}
	c := &client{dir: t.TempDir(), phase: "ready", account: "demo@example.com", transport: localTransport{peer: cmp.Or(os.Getenv("LC_TEST_PHONE"), "test-phone")}, targets: []laptop{{"laptop", "laptop-connect", true, addr}}}
	if other := os.Getenv("LC_TEST_SECOND"); other != "" {
		host, _, err := net.SplitHostPort(other)
		if err != nil || host != "127.0.0.1" {
			t.Fatal("local tests only")
		}
		c.targets = append(c.targets, laptop{"laptop2", "laptop-connect-1", true, other})
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := &http.Server{Handler: c.handler(ln.Addr().String(), "test", os.DirFS("../../dist"))}
	go srv.Serve(ln)
	defer srv.Close()
	fmt.Println("UI http://" + ln.Addr().String())
	io.Copy(io.Discard, os.Stdin)
}
