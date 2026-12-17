package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"tailscale.com/client/tailscale/apitype"
	"tailscale.com/tailcfg"
	"testing"
)

func TestPrivateLink(t *testing.T) {
	for _, test := range []struct {
		label    string
		user     tailcfg.UserID
		tags     []string
		expected int
	}{{"owner", 1, nil, 200}, {"different member", 2, nil, 403}, {"tagged", 1, []string{"tag:test"}, 403}, {"unknown", 0, nil, 403}} {
		t.Run(test.label, func(t *testing.T) {
			who := func(context.Context, string) (*apitype.WhoIsResponse, error) {
				return &apitype.WhoIsResponse{Node: &tailcfg.Node{StableID: "phone", User: test.user, Tags: test.tags}, UserProfile: &tailcfg.UserProfile{ID: test.user}}, nil
			}
			next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("X-LC-Device") != "phone" {
					t.Error("missing authenticated device")
				}
				w.WriteHeader(200)
			})
			res := httptest.NewRecorder()
			req := httptest.NewRequest("GET", "/", nil)
			req.Header.Set("X-LC-Device", "spoofed-attacker-device")
			onlyOwner(1, who, next).ServeHTTP(res, req)
			if res.Code != test.expected {
				t.Errorf("got %d, want %d", res.Code, test.expected)
			}
		})
	}
	// Edge-case invariant checks: nil peer, nil node, empty StableID, mismatched UserProfile.ID, zero owner
	badCases := []struct {
		name  string
		owner tailcfg.UserID
		resp  *apitype.WhoIsResponse
	}{
		{"nil peer", 1, nil},
		{"nil node", 1, &apitype.WhoIsResponse{UserProfile: &tailcfg.UserProfile{ID: 1}}},
		{"nil profile", 1, &apitype.WhoIsResponse{Node: &tailcfg.Node{StableID: "p", User: 1}}},
		{"empty stable id", 1, &apitype.WhoIsResponse{Node: &tailcfg.Node{StableID: "", User: 1}, UserProfile: &tailcfg.UserProfile{ID: 1}}},
		{"mismatched profile", 1, &apitype.WhoIsResponse{Node: &tailcfg.Node{StableID: "p", User: 1}, UserProfile: &tailcfg.UserProfile{ID: 2}}},
		{"zero owner", 0, &apitype.WhoIsResponse{Node: &tailcfg.Node{StableID: "p", User: 0}, UserProfile: &tailcfg.UserProfile{ID: 0}}},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			who := func(context.Context, string) (*apitype.WhoIsResponse, error) { return tc.resp, nil }
			res := httptest.NewRecorder()
			onlyOwner(tc.owner, who, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				t.Fatal("handler must not be reached")
			})).ServeHTTP(res, httptest.NewRequest("GET", "/", nil))
			if res.Code != 403 {
				t.Fatalf("got %d, want 403", res.Code)
			}
		})
	}
}

func TestConnAuthCacheAndExpiry(t *testing.T) {
	calls := 0
	allow := true
	who := func(context.Context, string) (*apitype.WhoIsResponse, error) {
		calls++
		if !allow {
			return &apitype.WhoIsResponse{Node: &tailcfg.Node{StableID: "phone", User: 2}, UserProfile: &tailcfg.UserProfile{ID: 2}}, nil
		}
		return &apitype.WhoIsResponse{Node: &tailcfg.Node{StableID: "phone", User: 1}, UserProfile: &tailcfg.UserProfile{ID: 1}}, nil
	}
	h := onlyOwner(1, who, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-LC-Device") != "phone" {
			t.Fatal("wrong X-LC-Device")
		}
		w.WriteHeader(200)
	}))
	ca := &connAuth{}
	ctx := context.WithValue(context.Background(), connAuthKey{}, ca)
	for i := 0; i < 20; i++ {
		res := httptest.NewRecorder()
		req := httptest.NewRequest("GET", "/api/thumb", nil).WithContext(ctx)
		req.Header.Set("X-LC-Device", "attacker-spoof")
		h.ServeHTTP(res, req)
		if res.Code != 200 {
			t.Fatalf("req %d: got %d", i, res.Code)
		}
	}
	if calls != 1 {
		t.Fatalf("expected 1 WhoIs call on cached conn, got %d", calls)
	}
	// Expire cache -> must re-check WhoIs and reject revoked/different user
	ca.expires = ca.expires.Add(-whoisCacheTTL * 2)
	allow = false
	res := httptest.NewRecorder()
	h.ServeHTTP(res, httptest.NewRequest("GET", "/api/thumb", nil).WithContext(ctx))
	if res.Code != 403 || calls != 2 {
		t.Fatalf("expected 403 after TTL expiry (calls=2), got code=%d calls=%d", res.Code, calls)
	}
}
