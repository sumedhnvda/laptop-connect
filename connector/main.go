// The private connector has its own Tailscale identity and one private listener.
// It never registers a listener for the desktop controls.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
)

var login = regexp.MustCompile("https://login[.]tailscale[.]com/[a-zA-Z0-9/_-]+")

func event(name, value string) {
	b, _ := json.Marshal(map[string]string{name: value})
	fmt.Println(string(b))
}

type identify func(context.Context, string) (*apitype.WhoIsResponse, error)

type connAuthKey struct{}
type connAuth struct {
	mu       sync.Mutex
	stableID string
	expires  time.Time
}

const whoisCacheTTL = 10 * time.Second

func onlyOwner(owner tailcfg.UserID, whois identify, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var stableID string
		if ca, ok := r.Context().Value(connAuthKey{}).(*connAuth); ok && owner != 0 {
			now := time.Now()
			ca.mu.Lock()
			if ca.stableID != "" && now.Before(ca.expires) {
				stableID = ca.stableID
			}
			ca.mu.Unlock()
		}
		if stableID == "" {
			peer, err := whois(r.Context(), r.RemoteAddr)
			if err != nil || owner == 0 || peer == nil || peer.Node == nil || peer.Node.IsTagged() || peer.Node.User != owner || peer.Node.StableID == "" || peer.UserProfile == nil || peer.UserProfile.ID != owner {
				http.Error(w, "Use the same Tailscale account as the laptop.", http.StatusForbidden)
				return
			}
			stableID = string(peer.Node.StableID)
			if ca, ok := r.Context().Value(connAuthKey{}).(*connAuth); ok {
				ca.mu.Lock()
				ca.stableID = stableID
				ca.expires = time.Now().Add(whoisCacheTTL)
				ca.mu.Unlock()
			}
		}
		// Pass only the authenticated device identity to the local file service.
		r.Header.Set("X-LC-Device", stableID)
		next.ServeHTTP(w, r)
	})
}

type proxyBufPool struct{ pool sync.Pool }

func (p *proxyBufPool) Get() []byte {
	if b, ok := p.pool.Get().(*[]byte); ok {
		return *b
	}
	return make([]byte, 256*1024)
}

func (p *proxyBufPool) Put(b []byte) {
	if cap(b) >= 256*1024 {
		b = b[:256*1024]
		p.pool.Put(&b)
	}
}

func connectorName() string {
	suffix := strings.Trim(regexp.MustCompile("[^a-z0-9]+").ReplaceAllString(strings.ToLower(os.Getenv("LC_SERVER_NAME")), "-"), "-")
	if suffix != "" && len(suffix) <= 45 {
		return "foldway-server-" + suffix
	}
	return "foldway"
}

func main() {
	if len(os.Args) != 4 {
		os.Exit(2)
	}
	upstream, err := url.Parse("http://" + os.Args[1])
	if err != nil || upstream.Hostname() != "127.0.0.1" || upstream.Port() == "" {
		os.Exit(2)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	nameHint := connectorName()
	// Keep existing network identities discoverable by older paired Android builds.
	if _, err := os.Stat(os.Args[2] + "/tailscaled.state"); err == nil {
		if _, fresh := os.Stat(os.Args[2] + "/foldway-name"); fresh != nil {
			if nameHint == "foldway" {
				nameHint = "laptop-connect"
			} else {
				nameHint = strings.Replace(nameHint, "foldway-server-", "lc-server-", 1)
			}
		}
	} else if os.IsNotExist(err) {
		os.MkdirAll(os.Args[2], 0700)
		os.WriteFile(os.Args[2]+"/foldway-name", []byte("1"), 0600)
	}
	node := &tsnet.Server{
		Hostname: nameHint, Dir: os.Args[2],
		UserLogf: func(format string, a ...any) {
			if link := login.FindString(fmt.Sprintf(format, a...)); link != "" {
				event("login", link)
			}
		},
	}
	defer node.Close()
	status, err := node.Up(ctx)
	if err != nil {
		return
	}
	if status.Self == nil || status.Self.UserID == 0 || status.Self.IsTagged() {
		event("setup", "user")
		return
	}
	local, err := node.LocalClient()
	if err != nil {
		return
	}
	account := "Signed in"
	if u, ok := status.User[status.Self.UserID]; ok && u.LoginName != "" {
		account = u.LoginName
	}
	event("account", account)
	var ln net.Listener
	app := os.Args[3] == "app"
	if app {
		// tsnet listens only inside this user's private mesh. No public DNS or certificate needed.
		ln, err = node.Listen("tcp", ":42733")
	} else {
		if status.CurrentTailnet == nil || !status.CurrentTailnet.MagicDNSEnabled || len(status.CertDomains) == 0 {
			approval := "https://login.tailscale.com/admin/dns"
			checkCtx, stop := context.WithTimeout(ctx, 8*time.Second)
			if prompt, e := local.QueryFeature(checkCtx, "serve"); e == nil && prompt.URL != "" {
				approval = prompt.URL
			}
			stop()
			event("permission", approval)
			for {
				select {
				case <-ctx.Done():
					return
				case <-time.After(2 * time.Second):
				}
				st, e := local.StatusWithoutPeers(ctx)
				if e != nil || st.Self == nil || st.Self.UserID != status.Self.UserID {
					continue
				}
				if st.CurrentTailnet != nil && st.CurrentTailnet.MagicDNSEnabled && len(st.CertDomains) > 0 {
					status = st
					break
				}
			}
		}
		ln, err = node.ListenTLS("tcp", ":443")
	}
	if err != nil {
		return
	}
	defer ln.Close()
	proxy := httputil.NewSingleHostReverseProxy(upstream)
	proxy.Transport = &http.Transport{
		MaxIdleConns:        64,
		MaxIdleConnsPerHost: 32,
		IdleConnTimeout:     60 * time.Second,
		ReadBufferSize:      256 * 1024,
		WriteBufferSize:     256 * 1024,
		DisableCompression:  true,
	}
	proxy.BufferPool = &proxyBufPool{}
	server := &http.Server{
		Handler: onlyOwner(status.Self.UserID, local.WhoIs, proxy),
		ConnContext: func(ctx context.Context, _ net.Conn) context.Context {
			return context.WithValue(ctx, connAuthKey{}, &connAuth{})
		},
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
	go func() { <-ctx.Done(); server.Close() }()
	if app {
		name := strings.Split(status.Self.DNSName, ".")[0]
		if name == "" {
			name = "foldway"
		}
		event("detail", name)
		event("app", "ready")
	} else {
		event("origin", "https://"+status.CertDomains[0])
	}
	server.Serve(ln)
}
