package httpserver

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"RCooLeR/DahuaBridge/internal/config"
	mediaapi "RCooLeR/DahuaBridge/internal/media"
)

func TestIntercomOfferErrorsAreSafeAndActionable(t *testing.T) {
	for _, test := range []struct {
		name   string
		err    error
		status int
		code   string
	}{
		{"busy", mediaapi.ErrIntercomBusy, http.StatusConflict, "intercom_busy"},
		{"codec", mediaapi.ErrIntercomCodecUnsupported, http.StatusUnsupportedMediaType, "intercom_codec_unsupported"},
		{"unavailable", mediaapi.ErrIntercomUnavailable, http.StatusBadGateway, "intercom_unavailable"},
	} {
		t.Run(test.name, func(t *testing.T) {
			server := newTestServerWithConfig(config.HTTPConfig{ListenAddress: ":0", MetricsPath: "/metrics", HealthPath: "/healthz"}, stubSnapshotReader{}, stubMediaReader{
				enabled: true,
				webrtcOffer: func(context.Context, string, string, mediaapi.WebRTCSessionDescription) (mediaapi.WebRTCSessionDescription, error) {
					return mediaapi.WebRTCSessionDescription{}, fmt.Errorf("rtsp://secret-user:secret-password@private: %w", test.err)
				},
			}, stubActionReader{})
			req := httptest.NewRequest(http.MethodPost, "/api/v1/media/webrtc/front_vto/stable/offer", strings.NewReader(`{"type":"offer","sdp":"v=0"}`))
			rec := httptest.NewRecorder()
			server.httpServer.Handler.ServeHTTP(rec, req)
			if rec.Code != test.status || !strings.Contains(rec.Body.String(), test.code) {
				t.Fatalf("unexpected status/code: %d %s", rec.Code, rec.Body.String())
			}
			if strings.Contains(rec.Body.String(), "secret-") || strings.Contains(rec.Body.String(), "private") {
				t.Fatal("offer response exposed upstream details")
			}
		})
	}
}
