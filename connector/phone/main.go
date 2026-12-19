// The Android WebView uses bundled UI assets. Only the paired laptop's API
// travels over tsnet. No app account, public hostname or DNS setup is needed.
package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"tailscale.com/net/netmon"
	"time"

	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsnet"
)

func main() {}

// Android reports handoffs to us. Wake the network monitor immediately
// instead of waiting for its ten-minute fallback polling cycle.
var activeMonitor atomic.Pointer[netmon.Monitor]

const proxyHost = "laptop-connect.invalid"

var authLink = regexp.MustCompile("https://login[.]tailscale[.]com/[a-zA-Z0-9/_-]+")
var hashedAsset = regexp.MustCompile(`-[A-Z0-9]{8}\.`)

type laptop struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Online bool   `json:"online"`
	addr   string
}
type client struct {
	sync.RWMutex
	dir                   string
	login, account, phase string
	targets               []laptop
	selected              string
	node                  *tsnet.Server
	joinCancel            context.CancelFunc
	transport             http.RoundTripper
	cookies               map[string]string
	cookiePaths           map[string]string
	cookieLoaded          map[string]bool
	proxy                 *httputil.ReverseProxy
	lastWake              atomic.Int64
	lastRefresh           atomic.Int64
	refreshing            atomic.Bool
}

func (c *client) wake(force bool) {
	now := time.Now().UnixMilli()
	prev := c.lastWake.Load()
	if !force && now-prev < 5000 {
		return
	}
	if force && now-prev < 1000 {
		return
	}
	if !c.lastWake.CompareAndSwap(prev, now) {
		return
	}
	if mon := activeMonitor.Load(); mon != nil {
		mon.InjectEvent()
	}
	c.RLock()
	tr, ok := c.transport.(*http.Transport)
	c.RUnlock()
	if ok && tr != nil {
		tr.CloseIdleConnections()
	}
}

func isJSONContentType(header string) bool {
	if header == "" {
		return false
	}
	media, _, _ := strings.Cut(header, ";")
	return strings.EqualFold(strings.TrimSpace(media), "application/json")
}

func (c *client) cookieFile(targetID string) string {
	if c.cookiePaths == nil {
		c.cookiePaths = make(map[string]string)
	}
	if p, ok := c.cookiePaths[targetID]; ok {
		return p
	}
	key := sha256.Sum256([]byte(targetID))
	p := filepath.Join(c.dir, "phone-"+hex.EncodeToString(key[:]))
	c.cookiePaths[targetID] = p
	return p
}

func (c *client) getSavedCookie(targetID string) string {
	c.RLock()
	if c.cookieLoaded != nil && c.cookieLoaded[targetID] {
		val := c.cookies[targetID]
		c.RUnlock()
		return val
	}
	c.RUnlock()

	c.Lock()
	defer c.Unlock()
	if c.cookies == nil {
		c.cookies = make(map[string]string)
		c.cookieLoaded = make(map[string]bool)
	}
	if c.cookieLoaded[targetID] {
		return c.cookies[targetID]
	}
	p := c.cookieFile(targetID)
	val := ""
	if raw, err := os.ReadFile(p); err == nil {
		val = string(raw)
	}
	c.cookies[targetID] = val
	c.cookieLoaded[targetID] = true
	return val
}

func (c *client) setSavedCookie(targetID, value string) error {
	c.Lock()
	defer c.Unlock()
	if c.cookies == nil {
		c.cookies = make(map[string]string)
		c.cookieLoaded = make(map[string]bool)
	}
	p := c.cookieFile(targetID)
	if value == "" {
		delete(c.cookies, targetID)
		c.cookieLoaded[targetID] = true
		if c.dir != "" {
			_ = os.Remove(p)
		}
		return nil
	}
	if c.dir != "" {
		tmp := p + ".tmp"
		if err := os.WriteFile(tmp, []byte(value), 0600); err != nil {
			return err
		}
		if err := os.Rename(tmp, p); err != nil {
			_ = os.Remove(tmp)
			return err
		}
	}
	c.cookies[targetID] = value
	c.cookieLoaded[targetID] = true
	return nil
}

type targetKey struct{}

type proxyBufPool struct{ pool sync.Pool }

func (p *proxyBufPool) Get() []byte {
	if b, ok := p.pool.Get().(*[]byte); ok {
		return *b
	}
	b := make([]byte, 256*1024)
	return b
}

func (p *proxyBufPool) Put(b []byte) {
	if cap(b) >= 256*1024 {
		b = b[:256*1024]
		p.pool.Put(&b)
	}
}

var sharedProxyPool = &proxyBufPool{}

func (c *client) getProxy(transport http.RoundTripper) *httputil.ReverseProxy {
	c.RLock()
	p := c.proxy
	same := p != nil && p.Transport == transport
	c.RUnlock()
	if same {
		return p
	}
	c.Lock()
	defer c.Unlock()
	if c.proxy != nil && c.proxy.Transport == transport {
		return c.proxy
	}
	c.proxy = &httputil.ReverseProxy{
		Transport:  transport,
		BufferPool: sharedProxyPool,
		Rewrite: func(pr *httputil.ProxyRequest) {
			target, _ := pr.In.Context().Value(targetKey{}).(laptop)
			out := pr.Out
			out.URL.Scheme = "http"
			out.URL.Host = target.addr
			out.Host = proxyHost
			out.Header.Del("Cookie")
			out.Header.Del("Referer")
			out.Header.Set("Origin", "https://"+proxyHost)
			if value := c.getSavedCookie(target.ID); value != "" {
				out.AddCookie(&http.Cookie{Name: "__Host-lc", Value: value})
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			target, _ := resp.Request.Context().Value(targetKey{}).(laptop)
			for _, cookie := range resp.Cookies() {
				if cookie.Name != "__Host-lc" {
					continue
				}
				if err := c.setSavedCookie(target.ID, cookie.Value); err != nil {
					return err
				}
			}
			resp.Header.Del("Set-Cookie")
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, e error) {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(503)
			reply(w, map[string]string{"error": "Open Foldway on your laptop and choose Connect Android. Then try again."})
		},
	}
	return c.proxy
}

func available(status *ipnstate.Status) []laptop {
	list := []laptop{}
	if status == nil || status.Self == nil || status.Self.UserID == 0 || status.Self.IsTagged() {
		return list
	}
	for _, peer := range status.Peer {
		if peer == nil || peer.ID == "" || peer.UserID != status.Self.UserID || peer.IsTagged() || len(peer.TailscaleIPs) == 0 || (peer.HostName != "foldway" && peer.HostName != "laptop-connect" && !strings.HasPrefix(peer.HostName, "lc-server-") && !strings.HasPrefix(peer.HostName, "foldway-server-")) {
			continue
		}
		name := strings.Split(peer.DNSName, ".")[0]
		if name == "" {
			name = peer.HostName
		}
		ip := peer.TailscaleIPs[0]
		for _, candidate := range peer.TailscaleIPs {
			if candidate.Is4() {
				ip = candidate
				break
			}
		}
		list = append(list, laptop{string(peer.ID), name, peer.Online, net.JoinHostPort(ip.String(), "42733")})
	}
	sort.Slice(list, func(i, j int) bool {
		if list[i].Online != list[j].Online {
			return list[i].Online
		}
		return list[i].Name < list[j].Name
	})
	return list
}

func (c *client) begin(restart bool) {
	c.Lock()
	if restart && c.phase == "joining" && c.joinCancel != nil {
		c.joinCancel()
		c.joinCancel = nil
		c.phase = "idle"
		c.login = ""
	}
	if c.phase != "idle" && c.phase != "error" {
		c.Unlock()
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Minute)
	c.joinCancel = cancel
	c.phase = "joining"
	c.login = ""
	c.Unlock()
	go func() {
		node := &tsnet.Server{Dir: filepath.Join(c.dir, "mesh"), Hostname: "foldway-phone", UserLogf: func(f string, args ...any) {
			if link := authLink.FindString(fmt.Sprintf(f, args...)); link != "" {
				c.Lock()
				if c.phase == "joining" {
					c.login = link
				}
				c.Unlock()
			}
		}}
		var status *ipnstate.Status
		err := node.Start()
		if err == nil {
			if m, ok := node.Sys().NetMon.GetOK(); ok {
				activeMonitor.Store(m)
			}
			status, err = node.Up(ctx)
		}
		cancel()
		if err != nil || status == nil || status.Self == nil || status.Self.UserID == 0 || status.Self.IsTagged() {
			activeMonitor.Store(nil)
			node.Close()
			c.Lock()
			if c.phase == "joining" {
				c.phase = "error"
				c.login = ""
				c.joinCancel = nil
			}
			c.Unlock()
			return
		}
		c.Lock()
		c.node = node
		c.joinCancel = nil
		c.phase = "ready"
		c.login = ""
		account := "Signed in"
		if u, ok := status.User[status.Self.UserID]; ok && u.LoginName != "" {
			account = u.LoginName
		}
		c.account = account
		c.targets = available(status)
		c.transport = &http.Transport{
			DialContext:           node.Dial,
			IdleConnTimeout:       60 * time.Second,
			ResponseHeaderTimeout: 90 * time.Second,
			TLSHandshakeTimeout:   10 * time.Second,
			MaxIdleConns:          64,
			MaxIdleConnsPerHost:   32,
			ReadBufferSize:        256 * 1024,
			WriteBufferSize:       256 * 1024,
			DisableCompression:    true,
		}
		c.Unlock()
		os.WriteFile(filepath.Join(c.dir, "enrolled"), []byte("yes"), 0600)
	}()
}
func (c *client) refresh(ctx context.Context, force bool) {
	c.RLock()
	node := c.node
	hasTargets := len(c.targets) > 0
	c.RUnlock()
	if node == nil {
		return
	}
	now := time.Now().UnixMilli()
	prev := c.lastRefresh.Load()
	if !force && hasTargets && now-prev < 1500 {
		return
	}
	run := func(reqCtx context.Context) {
		defer c.refreshing.Store(false)
		c.lastRefresh.Store(time.Now().UnixMilli())
		local, err := node.LocalClient()
		if err != nil {
			return
		}
		sctx, cancel := context.WithTimeout(reqCtx, 4*time.Second)
		defer cancel()
		s, err := local.Status(sctx)
		if err != nil {
			return
		}
		c.Lock()
		if c.node == node {
			c.targets = available(s)
		}
		c.Unlock()
	}
	if !c.refreshing.CompareAndSwap(false, true) {
		return
	}
	if !force && hasTargets {
		// Return cached targets immediately while refreshing in the background.
		go run(context.Background())
		return
	}
	run(ctx)
}
func reply(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(value)
}
func (c *client) control(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/native/signout":
		if r.Method != "POST" {
			http.Error(w, "POST required", 405)
			return
		}
		c.Lock()
		node := c.node
		if node == nil || c.phase != "ready" {
			c.Unlock()
			http.Error(w, "Still connecting", 409)
			return
		}
		c.phase = "signing-out"
		c.Unlock()
		ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
		defer cancel()
		local, err := node.LocalClient()
		if err == nil {
			err = local.Logout(ctx)
		}
		if err != nil {
			c.Lock()
			c.phase = "ready"
			c.Unlock()
			http.Error(w, "Try again", 503)
			return
		}
		activeMonitor.Store(nil)
		node.Close()
		os.Remove(filepath.Join(c.dir, "enrolled"))
		files, _ := filepath.Glob(filepath.Join(c.dir, "phone-*"))
		for _, file := range files {
			os.Remove(file)
		}
		c.Lock()
		c.node = nil
		c.transport = nil
		c.proxy = nil
		c.cookies = nil
		c.cookieLoaded = nil
		c.cookiePaths = nil
		c.account = ""
		c.selected = ""
		c.targets = []laptop{}
		c.phase = "idle"
		c.Unlock()
	case "/native/start":
		if r.Method != "POST" {
			http.Error(w, "POST required", 405)
			return
		}
		var in struct{ Restart bool }
		_ = json.NewDecoder(io.LimitReader(r.Body, 1024)).Decode(&in)
		c.begin(in.Restart)
	case "/native/select":
		if r.Method != "POST" {
			http.Error(w, "POST required", 405)
			return
		}
		var in struct{ ID string }
		if json.NewDecoder(io.LimitReader(r.Body, 1024)).Decode(&in) != nil {
			http.Error(w, "Invalid selection", 400)
			return
		}
		c.Lock()
		found := in.ID == ""
		for _, t := range c.targets {
			if t.ID == in.ID {
				found = true
			}
		}
		if found {
			c.selected = in.ID
		}
		c.Unlock()
		if !found {
			http.Error(w, "Laptop unavailable", 404)
			return
		}
	case "/native/status":
		wake := r.URL.Query().Get("wake") == "1"
		if wake {
			c.wake(true)
		} else {
			c.RLock()
			needWake := c.phase == "joining" || (c.phase == "ready" && len(c.targets) == 0)
			c.RUnlock()
			if needWake {
				c.wake(false)
			}
		}
		c.refresh(r.Context(), wake)
	default:
		http.NotFound(w, r)
		return
	}
	c.RLock()
	defer c.RUnlock()
	reply(w, map[string]any{"phase": c.phase, "login": c.login, "account": c.account, "laptops": c.targets, "selected": c.selected})
}
func (c *client) api(w http.ResponseWriter, r *http.Request) {
	c.RLock()
	var target laptop
	selected := c.selected
	// Background tasks and federated reads explicitly address a known peer.
	peer := r.Header.Get("X-LC-Peer")
	r.Header.Del("X-LC-Peer")
	if peer != "" {
		switch r.URL.Path {
		case "/api/workspace", "/api/download", "/api/list", "/api/part", "/api/mkdir", "/api/status":
			selected = peer
		default:
			c.RUnlock()
			http.Error(w, "Unsupported peer operation", 403)
			return
		}
	}
	for _, t := range c.targets {
		if t.ID == selected {
			target = t
			break
		}
	}
	transport := c.transport
	c.RUnlock()
	if target.addr == "" || transport == nil {
		http.Error(w, "Choose a laptop", 503)
		return
	}
	if r.URL.Path == "/api/upload" || r.URL.Path == "/api/mkdir" || r.URL.Path == "/api/part" || r.URL.Path == "/api/workspace" {
		if r.Header.Get("X-LC-Target") != target.ID {
			w.WriteHeader(http.StatusConflict)
			reply(w, map[string]string{"error": "Laptop changed. Choose the destination again."})
			return
		}
		r.Header.Del("X-LC-Target")
	}
	ctx := context.WithValue(r.Context(), targetKey{}, target)
	c.getProxy(transport).ServeHTTP(w, r.WithContext(ctx))
}
func computeBundleETag(assets fs.FS) string {
	h := sha256.New()
	for _, name := range []string{"index.html", "app.js", "app.css"} {
		if b, err := fs.ReadFile(assets, name); err == nil {
			h.Write(b)
		}
	}
	return `"` + hex.EncodeToString(h.Sum(nil)[:8]) + `"`
}
func (c *client) handler(host, proof string, assets fs.FS) http.Handler {
	static := http.FileServer(http.FS(assets))
	proofBytes := []byte(proof)
	bundleETag := computeBundleETag(assets)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		cookie, e := r.Cookie("lc_android")
		validMethod := r.Method == "GET" || r.Method == "HEAD" || r.Method == "POST"
		validProof := e == nil && subtle.ConstantTimeCompare([]byte(cookie.Value), proofBytes) == 1
		validType := isJSONContentType(r.Header.Get("Content-Type"))
		if r.URL.Path == "/api/upload" || r.URL.Path == "/api/part" {
			validType = r.Header.Get("Content-Type") == "application/octet-stream"
		}
		if r.Host != host || !validMethod || !validProof || (r.Method == "POST" && (r.Header.Get("Origin") != "http://"+host || !validType)) {
			http.Error(w, "Open Foldway to continue.", 403)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			c.api(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/native/") {
			c.control(w, r)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; media-src 'self' blob:; img-src 'self' blob: data:; script-src 'self' 'wasm-unsafe-eval'")
		ext := filepath.Ext(r.URL.Path)
		w.Header().Set("ETag", bundleETag)
		if hashedAsset.MatchString(r.URL.Path) || ext == ".woff2" || ext == ".wasm" || ext == ".bcmap" {
			w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "private, no-cache")
		}
		if r.Header.Get("If-None-Match") == bundleETag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		switch ext {
		case ".js", ".mjs":
			w.Header().Set("Content-Type", "text/javascript")
		case ".css":
			w.Header().Set("Content-Type", "text/css")
		case ".woff2":
			w.Header().Set("Content-Type", "font/woff2")
		case ".svg":
			w.Header().Set("Content-Type", "image/svg+xml")
		case ".wasm":
			w.Header().Set("Content-Type", "application/wasm")
		}
		static.ServeHTTP(w, r)
	})
}
func launch(dir string, assets fs.FS) string {
	c := &client{dir: dir, phase: "idle", targets: []laptop{}}
	key := make([]byte, 32)
	rand.Read(key)
	proof := hex.EncodeToString(key)
	// Keep local storage such as playback position on the same per-install origin.
	portFile := filepath.Join(dir, "port")
	portBytes, _ := os.ReadFile(portFile)
	port := strings.TrimSpace(string(portBytes))
	var ln net.Listener
	var err error
	if port != "" && port != "0" {
		ln, err = net.Listen("tcp", "127.0.0.1:"+port)
	}
	if ln == nil || err != nil {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		return ""
	}
	addr := ln.Addr().String()
	os.WriteFile(portFile, []byte(strings.Split(addr, ":")[1]), 0600)
	srv := &http.Server{Handler: c.handler(addr, proof, assets), ReadHeaderTimeout: 8 * time.Second}
	go srv.Serve(ln)
	if _, e := os.Stat(filepath.Join(dir, "enrolled")); e == nil {
		c.begin(false)
	}
	return "http://" + addr + " " + proof
}
