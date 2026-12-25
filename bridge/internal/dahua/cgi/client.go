package cgi

import (
	"bytes"
	"context"
	"encoding/hex"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"
	"uuid"

	"RCooLeR/DahuaBridge/internal/config"
	"RCooLeR/DahuaBridge/internal/dahua"
	dahuatransport "RCooLeR/DahuaBridge/internal/dahua/transport"
	"RCooLeR/DahuaBridge/internal/metrics"
	"github.com/rs/zerolog"
)

type Client struct {
	deviceID string
	baseURL  string
	username string
	password string
	http     *http.Client
	stream   *http.Client
	metrics  *metrics.Registry
	logger   zerolog.Logger

	mu                 sync.Mutex
	challenge          map[string]string
	nonceSeq           int
	preferredAlgorithm string
}

func New(cfg config.DeviceConfig, metricsRegistry *metrics.Registry, loggers ...zerolog.Logger) *Client {
	logger := zerolog.Nop()
	if len(loggers) > 0 {
		logger = loggers[0]
	}
	return &Client{
		deviceID: cfg.ID,
		baseURL:  cfg.BaseURL,
		username: cfg.Username,
		password: cfg.Password,
		http:     newHTTPClient(cfg),
		stream:   newStreamClient(cfg),
		metrics:  metricsRegistry,
		logger:   logger.With().Str("component", "dahua_cgi").Str("device_id", cfg.ID).Logger(),
	}
}

func (c *Client) UpdateConfig(cfg config.DeviceConfig) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.baseURL = cfg.BaseURL
	c.username = cfg.Username
	c.password = cfg.Password
	c.http = newHTTPClient(cfg)
	c.stream = newStreamClient(cfg)
	c.challenge = nil
	c.nonceSeq = 0
	c.preferredAlgorithm = ""
}

func (c *Client) GetText(ctx context.Context, path string, query url.Values) (string, error) {
	baseURL, client := c.currentHTTPState()
	endpoint := path
	reqURL := baseURL + path
	if len(query) > 0 {
		reqURL += "?" + encodeQuery(query)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return "", err
	}

	resp, err := c.do(req, client)
	if err != nil {
		c.metrics.ObserveDahuaRequest(c.deviceID, endpoint, http.MethodGet, "transport_error")
		return "", err
	}
	defer resp.Body.Close()

	c.metrics.ObserveDahuaRequest(c.deviceID, endpoint, http.MethodGet, fmt.Sprintf("%d", resp.StatusCode))

	const maxTextBodyBytes = 16 << 20 // 16 MiB
	body, err := readBoundedBody(resp.Body, maxTextBodyBytes)
	if err != nil {
		return "", err
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("unexpected status %s: %s", resp.Status, excerptBody(body, 512))
	}

	return string(body), nil
}

func (c *Client) GetKeyValues(ctx context.Context, path string, query url.Values) (map[string]string, error) {
	body, err := c.GetText(ctx, path, query)
	if err != nil {
		return nil, err
	}

	return dahua.ParseKeyValueBody(body), nil
}

func (c *Client) GetBinary(ctx context.Context, path string, query url.Values) ([]byte, string, error) {
	baseURL, client := c.currentHTTPState()
	endpoint := path
	reqURL := baseURL + path
	if len(query) > 0 {
		reqURL += "?" + encodeQuery(query)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, "", err
	}

	resp, err := c.do(req, client)
	if err != nil {
		c.metrics.ObserveDahuaRequest(c.deviceID, endpoint, http.MethodGet, "transport_error")
		return nil, "", err
	}
	defer resp.Body.Close()

	c.metrics.ObserveDahuaRequest(c.deviceID, endpoint, http.MethodGet, fmt.Sprintf("%d", resp.StatusCode))

	const maxBinaryBodyBytes = 32 << 20 // 32 MiB
	body, err := readBoundedBody(resp.Body, maxBinaryBodyBytes)
	if err != nil {
		return nil, "", err
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, "", fmt.Errorf("unexpected status %s", resp.Status)
	}

	return body, resp.Header.Get("Content-Type"), nil
}

func (c *Client) OpenStream(ctx context.Context, path string, query url.Values) (*http.Response, error) {
	baseURL, client := c.currentStreamState()
	reqURL := baseURL + path
	if len(query) > 0 {
		reqURL += "?" + encodeQuery(query)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, err
	}

	resp, err := c.do(req, client)
	if err != nil {
		c.metrics.ObserveDahuaRequest(c.deviceID, path, http.MethodGet, "transport_error")
		return nil, err
	}

	c.metrics.ObserveDahuaRequest(c.deviceID, path, http.MethodGet, fmt.Sprintf("%d", resp.StatusCode))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		defer resp.Body.Close()
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
		return nil, fmt.Errorf("unexpected status %s: %s", resp.Status, excerptBody(body, 512))
	}

	return resp, nil
}

func (c *Client) do(req *http.Request, client *http.Client) (*http.Response, error) {
	started := time.Now()
	resp, err := c.doWithDigest(req, client)
	c.logHTTPRequest(req, resp, err, time.Since(started))
	return resp, err
}

func (c *Client) doWithDigest(req *http.Request, client *http.Client) (*http.Response, error) {
	// VTO firmware can use single-use nonces and offer an algorithm it rejects.
	// Only explicit authentication failures are retried, never transport errors.
	tried := make(map[string]bool)
	fresh := false
	for attempt := 0; attempt < 8; attempt++ {
		next := req.Clone(req.Context())
		auth := c.authorizationHeader(next)
		algorithm := digestAlgorithm(parseDigestChallenge(auth))
		if auth != "" {
			next.Header.Set("Authorization", auth)
		} else {
			next.Header.Del("Authorization")
		}
		resp, err := client.Do(next)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode != http.StatusUnauthorized {
			if auth != "" && shouldRetryDigestChallenge(resp) {
				resp.Body.Close()
				c.setChallenge(nil)
				fresh = false
				continue
			}
			if auth != "" && resp.StatusCode >= 200 && resp.StatusCode < 300 {
				c.mu.Lock()
				c.preferredAlgorithm = algorithm
				c.mu.Unlock()
			}
			return resp, nil
		}
		challenges := parseDigestChallenges(resp.Header.Values("WWW-Authenticate"))
		resp.Body.Close()
		stale := false
		for _, challenge := range challenges {
			stale = stale || strings.EqualFold(challenge["stale"], "true")
		}
		if auth != "" && fresh && !stale {
			tried[algorithm] = true
		}
		if len(challenges) == 0 && auth != "" {
			// Some firmware rejects an algorithm with a bare 401. Fetch fresh
			// challenges without Authorization, then try the remaining algorithm.
			c.setChallenge(nil)
			fresh = false
			continue
		}
		c.mu.Lock()
		preferred := c.preferredAlgorithm
		c.mu.Unlock()
		challenge := selectDigestChallenge(challenges, tried, preferred)
		if challenge == nil {
			return nil, fmt.Errorf("digest authentication rejected or no supported challenge")
		}
		c.setChallenge(challenge)
		fresh = true
	}
	return nil, fmt.Errorf("digest authentication retry limit exceeded")
}

func (c *Client) logHTTPRequest(req *http.Request, resp *http.Response, err error, duration time.Duration) {
	if req == nil {
		return
	}
	event := c.logger.Debug().
		Str("method", req.Method).
		Str("path", req.URL.Path).
		Dur("duration", duration)
	if req.URL.RawQuery != "" {
		event.Str("query", redactQuery(req.URL.Query()))
	}
	if resp != nil {
		event.Int("status", resp.StatusCode)
		if contentLength := strings.TrimSpace(resp.Header.Get("Content-Length")); contentLength != "" {
			event.Str("content_length", contentLength)
		}
		if contentType := strings.TrimSpace(resp.Header.Get("Content-Type")); contentType != "" {
			event.Str("content_type", contentType)
		}
	}
	if err != nil {
		event.Err(err)
	}
	event.Msg("dahua cgi request")
}

func redactQuery(query url.Values) string {
	if len(query) == 0 {
		return ""
	}
	redacted := make(url.Values, len(query))
	for key, values := range query {
		nextValues := append([]string(nil), values...)
		if shouldRedactQueryKey(key) {
			for index := range nextValues {
				nextValues[index] = "[redacted]"
			}
		}
		redacted[key] = nextValues
	}
	return encodeQuery(redacted)
}

func shouldRedactQueryKey(key string) bool {
	normalized := strings.ToLower(strings.TrimSpace(key))
	return strings.Contains(normalized, "password") ||
		strings.Contains(normalized, "passwd") ||
		strings.Contains(normalized, "pwd") ||
		strings.Contains(normalized, "token") ||
		strings.Contains(normalized, "secret")
}

func shouldRetryDigestChallenge(resp *http.Response) bool {
	if resp == nil || resp.StatusCode != http.StatusForbidden || resp.Body == nil {
		return false
	}

	const maxCheckBytes = 64 << 10
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxCheckBytes))
	if err != nil {
		return false
	}
	resp.Body = io.NopCloser(io.MultiReader(bytes.NewReader(body), resp.Body))
	return strings.Contains(strings.TrimSpace(string(body)), "Authority:check failure.")
}

func readBoundedBody(r io.Reader, limit int64) ([]byte, error) {
	body, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(body)) > limit {
		return nil, fmt.Errorf("response body exceeded limit of %d bytes", limit)
	}
	return body, nil
}

func excerptBody(body []byte, maxBytes int) string {
	trimmed := strings.TrimSpace(string(body))
	if len(trimmed) > maxBytes {
		return trimmed[:maxBytes] + "..."
	}
	return trimmed
}

func encodeQuery(query url.Values) string {
	if len(query) == 0 {
		return ""
	}

	pairs := make([]string, 0, len(query))
	appendKey := func(key string, values []string) {
		escapedKey := url.QueryEscape(key)
		for _, value := range values {
			pairs = append(pairs, escapedKey+"="+url.QueryEscape(value))
		}
	}

	if actionValues, ok := query["action"]; ok {
		appendKey("action", actionValues)
	}

	keys := make([]string, 0, len(query))
	for key := range query {
		if key == "action" {
			continue
		}
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		appendKey(key, query[key])
	}

	return strings.Join(pairs, "&")
}

func (c *Client) setChallenge(challenge map[string]string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.challenge = challenge
	c.nonceSeq = 0
}

func (c *Client) authorizationHeader(req *http.Request) string {
	c.mu.Lock()
	defer c.mu.Unlock()

	if len(c.challenge) == 0 {
		return ""
	}

	c.nonceSeq++

	realm := c.challenge["realm"]
	nonce := c.challenge["nonce"]
	opaque := c.challenge["opaque"]
	algorithm := digestAlgorithm(c.challenge)
	hash := digestHasher(algorithm)
	if hash == nil || (c.challenge["qop"] != "" && pickQOP(c.challenge["qop"]) == "") {
		return ""
	}

	qop := pickQOP(c.challenge["qop"])
	uri := req.URL.RequestURI()
	cnonce := randomNonceHex()
	nc := fmt.Sprintf("%08x", c.nonceSeq)

	ha1 := hash(fmt.Sprintf("%s:%s:%s", c.username, realm, c.password))
	if strings.HasSuffix(algorithm, "-SESS") {
		ha1 = hash(fmt.Sprintf("%s:%s:%s", ha1, nonce, cnonce))
	}
	ha2 := hash(fmt.Sprintf("%s:%s", req.Method, uri))

	var response string
	if qop != "" {
		response = hash(fmt.Sprintf("%s:%s:%s:%s:%s:%s", ha1, nonce, nc, cnonce, qop, ha2))
	} else {
		response = hash(fmt.Sprintf("%s:%s:%s", ha1, nonce, ha2))
	}

	parts := []string{
		"Digest username=" + quoteDigest(c.username),
		"realm=" + quoteDigest(realm),
		"nonce=" + quoteDigest(nonce),
		"uri=" + quoteDigest(uri),
		"response=" + quoteDigest(response),
		fmt.Sprintf(`algorithm=%s`, algorithm),
	}

	if opaque != "" {
		parts = append(parts, "opaque="+quoteDigest(opaque))
	}

	if qop != "" {
		parts = append(parts,
			fmt.Sprintf("qop=%s", qop),
			fmt.Sprintf("nc=%s", nc),
			"cnonce="+quoteDigest(cnonce),
		)
	} else if strings.HasSuffix(algorithm, "-SESS") {
		parts = append(parts, "cnonce="+quoteDigest(cnonce))
	}

	return strings.Join(parts, ", ")
}

func (c *Client) currentHTTPState() (string, *http.Client) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.baseURL, c.http
}

func (c *Client) currentStreamState() (string, *http.Client) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.baseURL, c.stream
}

func newHTTPClient(cfg config.DeviceConfig) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = dahuatransport.LegacyTLSConfig(cfg.InsecureSkipTLS)
	return &http.Client{
		Transport:     transport,
		Timeout:       cfg.RequestTimeout,
		CheckRedirect: allowCGIHTTPSUpgrade,
	}
}

func newStreamClient(cfg config.DeviceConfig) *http.Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = dahuatransport.LegacyTLSConfig(cfg.InsecureSkipTLS)
	return &http.Client{Transport: transport, CheckRedirect: allowCGIHTTPSUpgrade}
}

func allowCGIHTTPSUpgrade(req *http.Request, via []*http.Request) error {
	// Some VTOs redirect CGI from HTTP to HTTPS. Keep the exact command and
	// device identity, while retaining the configured certificate policy.
	if len(via) == 0 || len(via) > 3 {
		return http.ErrUseLastResponse
	}
	initial := via[0].URL
	if initial.Scheme != "http" || req.URL.Scheme != "https" ||
		!strings.EqualFold(initial.Hostname(), req.URL.Hostname()) ||
		req.URL.User != nil || initial.User != nil ||
		req.URL.RequestURI() != initial.RequestURI() {
		return http.ErrUseLastResponse
	}
	return nil
}

func pickQOP(value string) string {
	for part := range strings.SplitSeq(value, ",") {
		qop := strings.TrimSpace(part)
		if qop == "auth" {
			return qop
		}
	}

	return ""
}

func randomNonceHex() string {
	nonce := uuid.NewV4()
	return hex.EncodeToString(nonce[:])
}
