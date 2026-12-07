package streams

import (
	"encoding/json"
	"net/url"
	"strings"
	"testing"

	"RCooLeR/DahuaBridge/internal/config"
	"RCooLeR/DahuaBridge/internal/dahua"
)

func TestVTONativeTalkUsesPrivateONVIFCredentials(t *testing.T) {
	for _, separateLogin := range []bool{false, true} {
		t.Run(map[bool]string{false: "device login", true: "onvif login"}[separateLogin], func(t *testing.T) {
			device := config.DeviceConfig{BaseURL: "http://vto.example", Username: "web-user", Password: "web-password"}
			if separateLogin {
				device.OnvifUsername, device.OnvifPassword = "talk-user", "talk-password"
			}
			input := CatalogInput{
				IncludeCredentials: true,
				VTOConfigs:         map[string]config.DeviceConfig{"front": device},
				ProbeResults: []*dahua.ProbeResult{{
					Root: dahua.Device{ID: "front", Kind: dahua.DeviceKindVTO, Attributes: map[string]string{"sub_codec": "H.264"}},
				}},
			}
			entries := BuildCatalog(input)
			if len(entries) != 1 {
				t.Fatalf("got %d entries", len(entries))
			}
			for _, profile := range entries[0].Profiles {
				parsed, err := url.Parse(profile.NativeTalkURL)
				if err != nil || parsed.Scheme != "rtsp" || parsed.Host != "vto.example:554" || parsed.User == nil {
					t.Fatal("missing direct VTO talk endpoint")
				}
				password, _ := parsed.User.Password()
				if parsed.User.Username() != device.ONVIFUsernameValue() || password != device.ONVIFPasswordValue() {
					t.Fatal("talk endpoint did not select the configured login")
				}
				// Even the operator catalog must not serialize a second secret URL.
				body, err := json.Marshal(profile)
				if err != nil || strings.Contains(string(body), "native_talk") || strings.Contains(string(body), "talk-password") {
					t.Fatal("private talk endpoint leaked into JSON")
				}
			}
			input.IncludeCredentials = false
			for _, profile := range BuildCatalog(input)[0].Profiles {
				if profile.NativeTalkURL != "" {
					t.Fatal("redacted catalog retained a private talk endpoint")
				}
			}
		})
	}
}
