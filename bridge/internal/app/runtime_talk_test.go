package app

import (
	"context"
	"errors"
	"testing"

	"RCooLeR/DahuaBridge/internal/config"
)

type talkPreparationProbe struct{ calls int }

func (*talkPreparationProbe) Snapshot(context.Context, int) ([]byte, string, error) {
	return nil, "", nil
}

func (p *talkPreparationProbe) PrepareTalk(context.Context) error {
	p.calls++
	return errors.New("synthetic preparation failure")
}

func TestNativeTalkPreparationUsesOnlyRegisteredVTO(t *testing.T) {
	runtime := newRuntimeServices(config.Config{}, nil)
	probe := &talkPreparationProbe{}
	runtime.RegisterVTO("front", probe, config.DeviceConfig{})
	if err := runtime.PrepareNativeTalk(t.Context(), "front"); err == nil || probe.calls != 1 {
		t.Fatalf("expected VTO preparation failure and one call, got %v/%d", err, probe.calls)
	}
	if err := runtime.PrepareNativeTalk(t.Context(), "other"); err != nil || probe.calls != 1 {
		t.Fatal("preparation invoked for an unregistered device")
	}
}
