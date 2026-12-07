package cgi

import (
	"crypto/md5"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"RCooLeR/DahuaBridge/internal/buildinfo"
	"RCooLeR/DahuaBridge/internal/config"
	"RCooLeR/DahuaBridge/internal/metrics"
)

func TestDigestParsesQuotedCommasAndMultipleChallenges(t *testing.T) {
	challenges := parseDigestChallenges([]string{`Basic realm="other", Digest Realm="front, gate", nonce="one", qop="auth-int,auth", algorithm=SHA-256`, `Digest realm="legacy", nonce="two", algorithm=MD5`})
	if len(challenges) != 2 || challenges[0]["realm"] != "front, gate" || challenges[0]["qop"] != "auth-int,auth" {
		t.Fatalf("unexpected parsed challenges: %#v", challenges)
	}
	selected := selectDigestChallenge(challenges, nil, "")
	if selected["nonce"] != "two" {
		t.Fatalf("expected legacy compatible challenge first: %#v", selected)
	}
	selected = selectDigestChallenge(challenges, nil, "SHA-256")
	if selected["nonce"] != "one" {
		t.Fatalf("expected remembered successful algorithm: %#v", selected)
	}
}

func TestDigestCalculatesAdvertisedAlgorithm(t *testing.T) {
	for _, algorithm := range []string{"MD5", "MD5-sess", "SHA-256", "SHA-256-sess"} {
		for _, qop := range []string{"", "auth-int,auth"} {
			t.Run(algorithm+"/"+qop, func(t *testing.T) {
				client := &Client{username: "user", password: "secret"}
				client.setChallenge(map[string]string{"realm": `front, "gate"`, "nonce": "nonce", "algorithm": algorithm, "qop": qop})
				req := httptest.NewRequest(http.MethodGet, "http://device/cgi-bin/configManager.cgi?action=getConfig&name=Encode", nil)
				parsed := parseDigestChallenge(client.authorizationHeader(req))
				hash := func(value string) string {
					if strings.HasPrefix(algorithm, "SHA-256") {
						return fmt.Sprintf("%x", sha256.Sum256([]byte(value)))
					}
					return fmt.Sprintf("%x", md5.Sum([]byte(value)))
				}
				ha1 := hash(`user:front, "gate":secret`)
				if strings.HasSuffix(algorithm, "sess") {
					ha1 = hash(ha1 + ":nonce:" + parsed["cnonce"])
				}
				ha2 := hash("GET:" + req.URL.RequestURI())
				expected := hash(ha1 + ":nonce:" + ha2)
				if qop != "" {
					expected = hash(ha1 + ":nonce:00000001:" + parsed["cnonce"] + ":auth:" + ha2)
				}
				if parsed["response"] != expected || parsed["realm"] != `front, "gate"` {
					t.Fatalf("unexpected digest response for %s", algorithm)
				}
			})
		}
	}
}

func TestClientRefreshesSingleUseNonce(t *testing.T) {
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch attempts.Add(1) {
		case 1:
			w.Header().Set("WWW-Authenticate", `Digest realm="front", nonce="first", qop="auth"`)
			w.WriteHeader(http.StatusUnauthorized)
		case 2:
			w.Header().Set("WWW-Authenticate", `Digest realm="front", nonce="second", qop="auth", stale=TRUE`)
			w.WriteHeader(http.StatusUnauthorized)
		case 3:
			parsed := parseDigestChallenge(r.Header.Get("Authorization"))
			if parsed["nonce"] != "second" || parsed["nc"] != "00000001" {
				t.Errorf("expected refreshed nonce and count")
			}
			fmt.Fprint(w, "OK")
		default:
			t.Error("unexpected retry")
			w.WriteHeader(http.StatusInternalServerError)
		}
	}))
	defer server.Close()
	client := newDigestTestClient(server.URL)
	if text, err := client.GetText(t.Context(), "/test", nil); err != nil || text != "OK" {
		t.Fatalf("request failed: %q, %v", text, err)
	}
}

func TestClientFallsBackAfterBare401AndRemembersSuccessfulAlgorithm(t *testing.T) {
	var authorized []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		parsed := parseDigestChallenge(r.Header.Get("Authorization"))
		if parsed == nil {
			w.Header().Add("WWW-Authenticate", `Digest realm="front", nonce="one", qop="auth", algorithm=MD5`)
			w.Header().Add("WWW-Authenticate", `Digest realm="front", nonce="two", qop="auth", algorithm=SHA-256`)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		authorized = append(authorized, parsed["algorithm"])
		if parsed["algorithm"] == "MD5" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		fmt.Fprint(w, "OK")
	}))
	defer server.Close()
	client := newDigestTestClient(server.URL)
	for range 2 {
		if _, err := client.GetText(t.Context(), "/test", nil); err != nil {
			t.Fatal(err)
		}
	}
	if strings.Join(authorized, ",") != "MD5,SHA-256,SHA-256" {
		t.Fatalf("unexpected algorithm attempts: %v", authorized)
	}
	if client.preferredAlgorithm != "SHA-256" {
		t.Fatalf("successful algorithm was not remembered")
	}
}

func TestClientRejectsUnsupportedDigestWithoutSendingCredentials(t *testing.T) {
	for _, challenge := range []string{`Digest realm="front", nonce="one", algorithm=SHA-512`, `Digest realm="front", nonce="one", qop="auth-int"`} {
		t.Run(challenge, func(t *testing.T) {
			var requests atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				if r.Header.Get("Authorization") != "" {
					t.Error("sent credentials for unsupported authentication")
				}
				w.Header().Set("WWW-Authenticate", challenge)
				w.WriteHeader(http.StatusUnauthorized)
			}))
			defer server.Close()
			_, err := newDigestTestClient(server.URL).GetText(t.Context(), "/test", nil)
			if err == nil || requests.Load() != 1 {
				t.Fatalf("expected one rejected request, got %d, %v", requests.Load(), err)
			}
		})
	}
}

func TestClientBoundsRepeatedStaleChallenges(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		w.Header().Set("WWW-Authenticate", `Digest realm="front", nonce="one", stale=true`)
		w.WriteHeader(http.StatusUnauthorized)
	}))
	defer server.Close()
	_, err := newDigestTestClient(server.URL).GetText(t.Context(), "/test", nil)
	if err == nil || requests.Load() != 8 {
		t.Fatalf("expected bounded failure, got %d, %v", requests.Load(), err)
	}
}

func TestClientDoesNotFollowCGIRedirect(t *testing.T) {
	var redirected atomic.Int32
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		redirected.Add(1)
		fmt.Fprint(w, "unexpected")
	}))
	defer target.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer server.Close()
	client := newDigestTestClient(server.URL)
	client.setChallenge(map[string]string{"realm": "front", "nonce": "one"})
	if _, err := client.GetText(t.Context(), "/test", nil); err == nil || redirected.Load() != 0 {
		t.Fatalf("redirect was followed or not reported: %d, %v", redirected.Load(), err)
	}
}

func TestClientFollowsSameHostHTTPSUpgradeWithConfiguredTLS(t *testing.T) {
	target := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RequestURI() != "/cgi-bin/configManager.cgi?action=getConfig&name=Encode" {
			t.Errorf("redirect changed the original command")
		}
		fmt.Fprint(w, "OK")
	}))
	defer target.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL+r.URL.RequestURI(), http.StatusTemporaryRedirect)
	}))
	defer server.Close()
	for _, insecureSkipTLS := range []bool{false, true} {
		t.Run(fmt.Sprintf("insecure_skip_tls=%t", insecureSkipTLS), func(t *testing.T) {
			client := New(config.DeviceConfig{
				ID: "test", BaseURL: server.URL, Username: "user", Password: "secret",
				RequestTimeout: 5 * time.Second, InsecureSkipTLS: insecureSkipTLS,
			}, metrics.New(buildinfo.Info()))
			body, err := client.GetText(t.Context(), "/cgi-bin/configManager.cgi", url.Values{"action": {"getConfig"}, "name": {"Encode"}})
			if insecureSkipTLS {
				if err != nil || body != "OK" {
					t.Fatalf("expected configured HTTPS upgrade, got %q, %v", body, err)
				}
			} else if err == nil {
				t.Fatal("untrusted certificate accepted without opt-in")
			}
		})
	}
}

func TestCGIHTTPSUpgradeRejectsChangedDeviceOrCommand(t *testing.T) {
	initial := httptest.NewRequest(http.MethodGet, "http://device.test/cgi-bin/configManager.cgi?action=setConfig&foo=bar", nil)
	for _, target := range []string{
		"https://other.test/cgi-bin/configManager.cgi?action=setConfig&foo=bar",
		"http://device.test/cgi-bin/configManager.cgi?action=setConfig&foo=bar",
		"https://device.test/cgi-bin/other.cgi?action=setConfig&foo=bar",
		"https://device.test/cgi-bin/configManager.cgi?action=setConfig&foo=changed",
		"https://user@device.test/cgi-bin/configManager.cgi?action=setConfig&foo=bar",
	} {
		t.Run(target, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, target, nil)
			if err := allowCGIHTTPSUpgrade(req, []*http.Request{initial}); err != http.ErrUseLastResponse {
				t.Fatalf("expected refused redirect, got %v", err)
			}
		})
	}
	upgrade := httptest.NewRequest(http.MethodGet, "https://device.test/cgi-bin/configManager.cgi?action=setConfig&foo=bar", nil)
	if err := allowCGIHTTPSUpgrade(upgrade, []*http.Request{initial, upgrade, upgrade, upgrade}); err != http.ErrUseLastResponse {
		t.Fatalf("expected bounded redirects, got %v", err)
	}
	secureInitial := httptest.NewRequest(http.MethodGet, "https://device.test/cgi-bin/configManager.cgi?action=setConfig&foo=bar", nil)
	if err := allowCGIHTTPSUpgrade(initial, []*http.Request{secureInitial}); err != http.ErrUseLastResponse {
		t.Fatalf("expected refused HTTPS downgrade, got %v", err)
	}
}

func newDigestTestClient(baseURL string) *Client {
	return New(config.DeviceConfig{ID: "test", BaseURL: baseURL, Username: "user", Password: "secret", RequestTimeout: 5 * time.Second}, metrics.New(buildinfo.Info()))
}
