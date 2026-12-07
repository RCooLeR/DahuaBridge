package vto

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"RCooLeR/DahuaBridge/internal/buildinfo"
	"RCooLeR/DahuaBridge/internal/config"
	"RCooLeR/DahuaBridge/internal/dahua/cgi"
	"RCooLeR/DahuaBridge/internal/metrics"
)

func TestPrepareTalkCodecPolicy(t *testing.T) {
	for _, test := range []struct {
		name                                             string
		enabled, allowWrites, alreadyReady, refusesCodec bool
		wantRequests, wantWrites                         int
		wantError                                        bool
	}{
		{name: "RTSP only needs no HTTP"},
		{name: "writes denied", enabled: true, wantError: true},
		{name: "already G711", enabled: true, allowWrites: true, alreadyReady: true, wantRequests: 1},
		{name: "set and verify", enabled: true, allowWrites: true, wantRequests: 3, wantWrites: 1},
		{name: "readback refuses change", enabled: true, allowWrites: true, refusesCodec: true, wantRequests: 3, wantWrites: 1, wantError: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			requests, writes := 0, 0
			ready := test.alreadyReady
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests++
				if r.URL.Query().Get("action") == "setConfig" {
					writes++
					if r.URL.Query().Get("Encode[0].MainFormat[0].Audio.Compression") != "G.711A" || r.URL.Query().Get("Encode[0].MainFormat[0].Audio.Frequency") != "8000" || len(r.URL.Query()) != 3 {
						t.Error("codec write modified unrelated settings")
					}
					ready = !test.refusesCodec
					fmt.Fprint(w, "OK")
					return
				}
				codec, frequency := "PCM", "16000"
				if ready {
					codec, frequency = "G.711A", "8000"
				}
				fmt.Fprintf(w, "table.Encode[0].MainFormat[0].Audio.Compression=%s\ntable.Encode[0].MainFormat[0].Audio.Frequency=%s\n", codec, frequency)
			}))
			defer server.Close()
			cfg := config.DeviceConfig{BaseURL: server.URL, TalkbackForceG711: test.enabled, AllowConfigWrites: test.allowWrites}
			driver := &Driver{cfg: cfg, client: cgi.New(cfg, metrics.New(buildinfo.Info()))}
			err := driver.PrepareTalk(context.Background())
			if (err != nil) != test.wantError || requests != test.wantRequests || writes != test.wantWrites {
				t.Fatalf("error=%v requests=%d writes=%d", err, requests, writes)
			}
		})
	}
}

func TestPrepareTalkRechecksFirmwareReverts(t *testing.T) {
	reads := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		reads++
		fmt.Fprint(w, "table.Encode[0].MainFormat[0].Audio.Compression=G.711A\ntable.Encode[0].MainFormat[0].Audio.Frequency=8000\n")
	}))
	defer server.Close()
	cfg := config.DeviceConfig{BaseURL: server.URL, TalkbackForceG711: true, AllowConfigWrites: true}
	driver := &Driver{cfg: cfg, client: cgi.New(cfg, metrics.New(buildinfo.Info()))}
	for range 2 {
		if err := driver.PrepareTalk(t.Context()); err != nil {
			t.Fatal(err)
		}
	}
	if reads != 2 {
		t.Fatalf("expected a fresh codec read before every talk, got %d", reads)
	}
}
