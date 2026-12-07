package vto

import (
	"context"
	"errors"
	"net/url"
	"strings"
)

// PrepareTalk checks the current codec before each explicitly requested talk.
// Firmware can revert to PCM between sessions. The policy is opt-in because it
// changes the device's main audio encoder, which can also affect other clients.
func (d *Driver) PrepareTalk(ctx context.Context) error {
	cfg := d.currentConfig()
	if !cfg.TalkbackForceG711 {
		return nil
	}
	if !cfg.AllowConfigWrites {
		return errors.New("talk codec policy requires configuration writes")
	}
	d.talkPrepareMu.Lock()
	defer d.talkPrepareMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	read := func() (map[string]string, error) {
		return d.client.GetKeyValues(ctx, "/cgi-bin/configManager.cgi", url.Values{"action": {"getConfig"}, "name": {"Encode"}})
	}
	values, err := read()
	if err != nil {
		return errors.New("read VTO talk codec failed")
	}
	if vtoTalkCodecReady(values) {
		return nil
	}
	// Write once; an unknown write outcome must not be retried blindly.
	if err := d.setConfigValues(ctx, url.Values{
		"action": {"setConfig"},
		"Encode[0].MainFormat[0].Audio.Compression": {"G.711A"},
		"Encode[0].MainFormat[0].Audio.Frequency":   {"8000"},
	}); err != nil {
		return errors.New("set VTO talk codec failed")
	}
	values, err = read()
	if err != nil || !vtoTalkCodecReady(values) {
		return errors.New("VTO did not confirm G.711A at 8000 Hz")
	}
	d.updateCachedConfigValue(func(metadata *cachedProbeMetadata) { metadata.encodeKV = cloneStringMap(values) })
	return nil
}

func vtoTalkCodecReady(values map[string]string) bool {
	return strings.EqualFold(values["table.Encode[0].MainFormat[0].Audio.Compression"], "G.711A") &&
		strings.TrimSpace(values["table.Encode[0].MainFormat[0].Audio.Frequency"]) == "8000"
}
