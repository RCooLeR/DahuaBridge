package httpserver

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"RCooLeR/DahuaBridge/internal/config"
	"RCooLeR/DahuaBridge/internal/dahua"
	"RCooLeR/DahuaBridge/internal/streams"
)

type toneTestMedia struct {
	stubMediaReader
	playTone func(context.Context, string) error
}

func (m toneTestMedia) PlayIntercomTestTone(ctx context.Context, id string) error {
	return m.playTone(ctx, id)
}

func TestIntercomToneRequiresExplicitVTOAction(t *testing.T) {
	calls := 0
	server := newTestServerWithConfig(config.HTTPConfig{ListenAddress: ":0", MetricsPath: "/metrics", HealthPath: "/healthz"}, stubSnapshotReader{
		listStreams: func(bool) []streams.Entry {
			return []streams.Entry{{ID: "front", DeviceKind: dahua.DeviceKindVTO}, {ID: "camera", DeviceKind: dahua.DeviceKindIPC}}
		},
	}, toneTestMedia{
		stubMediaReader: stubMediaReader{enabled: true},
		playTone: func(ctx context.Context, id string) error {
			if _, ok := ctx.Deadline(); !ok || id != "front" {
				t.Error("tone must have a deadline and a VTO target")
			}
			calls++
			return nil
		},
	}, stubActionReader{})
	for _, test := range []struct {
		method, id string
		status     int
	}{
		{http.MethodGet, "front", http.StatusMethodNotAllowed},
		{http.MethodPost, "camera", http.StatusNotFound},
		{http.MethodPost, "missing", http.StatusNotFound},
		{http.MethodPost, "front", http.StatusOK},
	} {
		req := httptest.NewRequest(test.method, "/api/v1/vto/"+test.id+"/intercom/test-tone", nil)
		rec := httptest.NewRecorder()
		server.httpServer.Handler.ServeHTTP(rec, req)
		if rec.Code != test.status {
			t.Fatalf("%s %s: expected %d, got %d", test.method, test.id, test.status, rec.Code)
		}
	}
	if calls != 1 {
		t.Fatalf("tone invoked %d times", calls)
	}
}
