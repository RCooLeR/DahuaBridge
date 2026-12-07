package config

import (
	"strings"
	"testing"
)

func TestTalkCodecPolicyRequiresConfigWritePermission(t *testing.T) {
	cfg := defaultConfig()
	cfg.Devices.VTO = []DeviceConfig{{ID: "front", BaseURL: "http://vto.example", Username: "test", Password: "synthetic", TalkbackForceG711: true}}
	if err := cfg.validate(); err == nil || !strings.Contains(err.Error(), "talkback_force_g711 requires allow_config_writes=true") {
		t.Fatalf("expected explicit write permission error, got %v", err)
	}
	cfg.Devices.VTO[0].AllowConfigWrites = true
	if err := cfg.validate(); err != nil {
		t.Fatal(err)
	}
}
