package media

import (
	"context"
	"encoding/binary"
	"fmt"
	"math"
	"time"
	"uuid"

	"github.com/bluenviron/mediacommon/v2/pkg/codecs/g711"
	"github.com/pion/webrtc/v4"
)

// PlayIntercomTestTone sends a fixed three-second, low-volume beep sequence to
// the VTO speaker. It acquires the same exclusive channel as browser speech.
func (m *Manager) PlayIntercomTestTone(ctx context.Context, streamID string) error {
	if !m.Enabled() {
		return ErrIntercomUnavailable
	}
	entry, profile, profileName, err := m.resolveStream(streamID, "quality")
	if err != nil || profile.NativeTalkURL == "" {
		return ErrIntercomUnavailable
	}
	sessionCtx, cancel := context.WithCancel(m.context())
	defer cancel()
	stopRequest := context.AfterFunc(ctx, cancel)
	defer stopRequest()
	session := &webrtcSession{key: entry.ID + ":talk-tone:" + uuid.NewV7().String(), streamID: entry.ID, profileName: profileName, profile: profile, parent: m, logger: m.logger, ctx: sessionCtx, cancel: cancel, startedAt: time.Now(), lastAccessAt: time.Now(), wantsNativeTalk: true}
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return ErrManagerClosed
	}
	for _, existing := range m.webrtcPeers {
		if existing.streamID == entry.ID && existing.wantsNativeTalk && existing.ctx.Err() == nil {
			m.mu.Unlock()
			return ErrIntercomBusy
		}
	}
	m.webrtcPeers[session.key] = session
	m.wg.Add(1)
	m.mu.Unlock()
	defer m.wg.Done()
	defer m.removeWebRTCSession(session.key, session)
	if preparer, ok := m.resolver.(interface {
		PrepareNativeTalk(context.Context, string) error
	}); ok {
		if err := preparer.PrepareNativeTalk(sessionCtx, entry.ID); err != nil {
			return fmt.Errorf("%w: codec preparation failed", ErrIntercomUnavailable)
		}
	}
	talk, err := openVTOBackchannel(sessionCtx, ctx, profile.NativeTalkURL)
	if err != nil {
		return err
	}
	session.mu.Lock()
	session.nativeTalk = talk
	session.uplinkActive = true
	session.uplinkTargetCount = 1
	session.uplinkCodec = "audio/PCMA"
	session.mu.Unlock()
	done := make(chan error, 1)
	go func() {
		done <- talk.run(sessionCtx, func() { session.mu.Lock(); session.uplinkForwardedPackets++; session.mu.Unlock() })
	}()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for frame := 0; frame < 150; frame++ {
		select {
		case <-sessionCtx.Done():
			<-done
			return sessionCtx.Err()
		case err := <-done:
			return err
		case <-ticker.C:
			talk.feed(talkToneFrame(frame), webrtc.MimeTypePCMA)
		}
	}
	close(talk.queue)
	err = <-done
	if sessionCtx.Err() != nil {
		return sessionCtx.Err()
	}
	return err
}

func talkToneFrame(frame int) []byte {
	pcm := make([]byte, 320)
	for i := range 160 {
		sample := frame*160 + i
		// Quarter-second beeps separated by short silence are recognizable
		// without the volume or surprise of a continuous full-scale tone.
		if sample%3200 >= 2000 {
			continue
		}
		value := int16(8191 * math.Sin(2*math.Pi*600*float64(sample)/8000))
		binary.BigEndian.PutUint16(pcm[i*2:], uint16(value))
	}
	encoded, _ := g711.Alaw(pcm).Marshal()
	return encoded
}
