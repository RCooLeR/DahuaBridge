package media

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"RCooLeR/DahuaBridge/internal/config"
	"RCooLeR/DahuaBridge/internal/streams"

	"github.com/bluenviron/gortsplib/v5/pkg/base"
	"github.com/bluenviron/gortsplib/v5/pkg/description"
	"github.com/bluenviron/gortsplib/v5/pkg/format"
	"github.com/bluenviron/mediacommon/v2/pkg/codecs/g711"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/rs/zerolog"
)

func TestSelectTalkFormatPrefersG711AndIgnoresReceiveAudio(t *testing.T) {
	receive := &description.Media{Type: description.MediaTypeAudio, Formats: []format.Format{&format.G711{PayloadTyp: 8, SampleRate: 8000, ChannelCount: 1}}}
	talk := &description.Media{Type: description.MediaTypeAudio, IsBackChannel: true, Formats: []format.Format{&format.LPCM{PayloadTyp: 97, BitDepth: 16, SampleRate: 16000, ChannelCount: 1}, &format.G711{PayloadTyp: 0, MULaw: true, SampleRate: 8000, ChannelCount: 1}, &format.G711{PayloadTyp: 8, SampleRate: 8000, ChannelCount: 1}}}
	media, codec := selectTalkFormat(&description.Session{Medias: []*description.Media{receive, talk}})
	if media != talk || codec.PayloadType() != 8 {
		t.Fatalf("selected unexpected media or codec: %v %v", media, codec)
	}
	media, codec = selectTalkFormat(&description.Session{Medias: []*description.Media{receive}})
	if media != nil || codec != nil {
		t.Fatal("receive-only audio must never be a talk target")
	}
}

func TestTalkPayloadTranscodesG711AndUsesNetworkEndianL16(t *testing.T) {
	pcm := []byte{0x10, 0x00, 0xf0, 0x00}
	alaw, err := g711.Alaw(pcm).Marshal()
	if err != nil {
		t.Fatal(err)
	}
	var decoded g711.Alaw
	decoded.Unmarshal(alaw)
	l16 := encodeTalkPayload(alaw, webrtc.MimeTypePCMA, &format.LPCM{BitDepth: 16, SampleRate: 16000, ChannelCount: 1})
	if len(l16) != 8 || !bytes.Equal(l16[:2], decoded[:2]) || !bytes.Equal(l16[4:6], decoded[2:4]) {
		t.Fatalf("unexpected L16 upsample: %x for %x", l16, decoded)
	}
	if int16(binary.BigEndian.Uint16(l16[:2])) <= 0 || int16(binary.BigEndian.Uint16(l16[4:6])) >= 0 {
		t.Fatal("L16 samples lost sign or network byte order")
	}
	ulaw := encodeTalkPayload(alaw, webrtc.MimeTypePCMA, &format.G711{MULaw: true, SampleRate: 8000, ChannelCount: 1})
	if bytes.Equal(alaw, ulaw) || len(ulaw) != 2 {
		t.Fatalf("G711 variant conversion failed: %x", ulaw)
	}
}

func TestTalkQueueBoundsAudioDuration(t *testing.T) {
	b := &vtoBackchannel{codec: &format.LPCM{BitDepth: 16, SampleRate: 48000, ChannelCount: 1}, queue: make(chan []byte, 16)}
	for range 20 {
		b.feed(make([]byte, 4096), webrtc.MimeTypePCMA)
	}
	if len(b.queue) != 16 {
		t.Fatalf("expected bounded full queue, got %d frames", len(b.queue))
	}
	total := 0
	for len(b.queue) > 0 {
		frame := <-b.queue
		total += len(frame)
		if len(frame) > 1920 {
			t.Fatalf("frame too long: %d", len(frame))
		}
	}
	if total > 48000*2*320/1000 {
		t.Fatalf("queued more than 320ms: %d bytes", total)
	}
}

func TestNativeTalkNegotiatesSeparateG711Microphone(t *testing.T) {
	server := newFakeTalkServer(t, base.StatusOK)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	talk, err := openVTOBackchannel(ctx, t.Context(), server.url)
	if err != nil {
		t.Fatal(err)
	}
	talkDone := make(chan error, 1)
	go func() { talkDone <- talk.run(ctx, func() {}) }()
	defer func() { cancel(); <-talkDone }()
	browser, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = browser.Close() })
	connected := make(chan struct{})
	var connectedOnce sync.Once
	browser.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		if state == webrtc.PeerConnectionStateConnected {
			connectedOnce.Do(func() { close(connected) })
		}
	})
	if _, err = browser.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatal(err)
	}
	if _, err = browser.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionRecvonly}); err != nil {
		t.Fatal(err)
	}
	mic, err := webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypePCMA, ClockRate: 8000, Channels: 1}, "mic", "browser")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = browser.AddTransceiverFromTrack(mic, webrtc.RTPTransceiverInit{Direction: webrtc.RTPTransceiverDirectionSendonly}); err != nil {
		t.Fatal(err)
	}
	offer, err := browser.CreateOffer(nil)
	if err != nil {
		t.Fatal(err)
	}
	browserGathered := webrtc.GatheringCompletePromise(browser)
	if err = browser.SetLocalDescription(offer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-browserGathered:
	case <-time.After(5 * time.Second):
		t.Fatal("browser ICE did not gather")
	}
	offer = *browser.LocalDescription()
	mids, err := sendingAudioMIDs(offer.SDP)
	if err != nil || len(mids) != 1 {
		t.Fatalf("sending media=%v err=%v", mids, err)
	}
	if err = validateTalkOffer(offer.SDP, mids); err != nil {
		t.Fatal(err)
	}
	bridge, _, err := newPeerConnection(nil, true, webrtcH264CodecCapability(streams.Profile{}, config.MediaConfig{}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = bridge.Close() })
	bridge.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		go func() {
			for {
				packet, _, err := track.ReadRTP()
				if err != nil {
					return
				}
				talk.feed(packet.Payload, track.Codec().MimeType)
			}
		}()
	})
	if err = bridge.SetRemoteDescription(offer); err != nil {
		t.Fatal(err)
	}
	if err = preferTalkCodecs(bridge, mids); err != nil {
		t.Fatal(err)
	}
	answer, err := bridge.CreateAnswer(nil)
	if err != nil {
		t.Fatal(err)
	}
	bridgeGathered := webrtc.GatheringCompletePromise(bridge)
	if err = bridge.SetLocalDescription(answer); err != nil {
		t.Fatal(err)
	}
	select {
	case <-bridgeGathered:
	case <-time.After(5 * time.Second):
		t.Fatal("bridge ICE did not gather")
	}
	answer = *bridge.LocalDescription()
	if err = browser.SetRemoteDescription(answer); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(answer.SDP, "opus/48000") || !strings.Contains(answer.SDP, "PCMA/8000") {
		t.Fatal("answer lost Opus preview or G711 microphone")
	}
	select {
	case <-connected:
	case <-time.After(5 * time.Second):
		t.Fatal("WebRTC peers did not connect")
	}
	for i := range 8 {
		if err := mic.WriteRTP(&rtp.Packet{Header: rtp.Header{Version: 2, PayloadType: 8, SequenceNumber: uint16(i), Timestamp: uint32(i * 160), SSRC: 123}, Payload: bytes.Repeat([]byte{0xd5}, 160)}); err != nil {
			t.Fatal(err)
		}
	}
	select {
	case packet := <-server.packets:
		if len(packet.Payload) != 1024 || !bytes.Equal(packet.Payload, bytes.Repeat([]byte{0xd5}, 1024)) {
			t.Fatal("microphone payload changed between browser and VTO")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("browser microphone RTP did not reach the VTO backchannel")
	}
}

func TestSendingAudioOfferDoesNotReserveReceiveOnlyPreviews(t *testing.T) {
	for _, direction := range []string{"recvonly", "inactive"} {
		sdp := "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=test\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 8\r\na=mid:0\r\na=" + direction + "\r\n"
		mids, err := sendingAudioMIDs(sdp)
		if err != nil || len(mids) != 0 {
			t.Fatalf("%s mids=%v err=%v", direction, mids, err)
		}
	}
	unsupported := "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=test\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\na=sendonly\r\na=rtpmap:111 opus/48000/2\r\n"
	mids, err := sendingAudioMIDs(unsupported)
	if err != nil {
		t.Fatal(err)
	}
	if !errors.Is(validateTalkOffer(unsupported, mids), ErrIntercomCodecUnsupported) {
		t.Fatal("Opus-only microphone offer should be rejected before device I/O")
	}
}

func TestNativeTalkRTSPHandshakePacketsAndCancellation(t *testing.T) {
	server := newFakeTalkServer(t, base.StatusOK)
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(cancel)
	talk, err := openVTOBackchannel(ctx, t.Context(), server.url)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- talk.run(ctx, func() {}) }()
	talk.feed(bytes.Repeat([]byte{0xd5}, 1024), webrtc.MimeTypePCMA)
	select {
	case packet := <-server.packets:
		if packet.PayloadType != 8 || !packet.Marker || packet.Timestamp != 0 || len(packet.Payload) != 1024 || !bytes.Equal(packet.Payload, bytes.Repeat([]byte{0xd5}, 1024)) {
			t.Fatalf("unexpected native RTP: %+v", packet.Header)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no native audio packet")
	}
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("native sender did not stop")
	}
	select {
	case <-server.closed:
	case <-time.After(5 * time.Second):
		t.Fatal("native RTSP connection did not close")
	}
	server.mu.Lock()
	defer server.mu.Unlock()
	if server.setupPath != "/talk-root/trackID=5" {
		t.Fatalf("wrong content-base/control path: %q", server.setupPath)
	}
	if !server.required || !server.played {
		t.Fatal("missing ONVIF backchannel Require or PLAY before sending")
	}
}

func TestNativeTalkBusyErrorDoesNotLeakEndpoint(t *testing.T) {
	server := newFakeTalkServer(t, base.StatusNotEnoughBandwidth)
	_, err := openVTOBackchannel(t.Context(), t.Context(), strings.Replace(server.url, "rtsp://", "rtsp://private-user:private-password@", 1))
	if !errors.Is(err, ErrIntercomBusy) || strings.Contains(err.Error(), "private-") || strings.Contains(err.Error(), server.url) {
		t.Fatalf("unexpected busy error %v", err)
	}
}

type nativeTalkResolver struct {
	endpoint     string
	prepareError error
}

func (r nativeTalkResolver) GetStream(id, profile string, _ bool) (streams.Entry, streams.Profile, bool) {
	return streams.Entry{ID: id}, streams.Profile{Name: profile, StreamURL: r.endpoint, NativeTalkURL: r.endpoint}, true
}

func (r nativeTalkResolver) PrepareNativeTalk(context.Context, string) error { return r.prepareError }

func TestNativeTalkAndTestToneShareExclusiveOwnership(t *testing.T) {
	manager := New(config.MediaConfig{Enabled: true}, nativeTalkResolver{endpoint: "rtsp://127.0.0.1:1/cam/realmonitor"}, zerolog.Nop(), nil)
	defer manager.Close()
	manager.webrtcPeers["owner"] = &webrtcSession{streamID: "vto", wantsNativeTalk: true, ctx: t.Context()}
	if !errors.Is(manager.PlayIntercomTestTone(t.Context(), "vto"), ErrIntercomBusy) {
		t.Fatal("test tone did not respect browser owner")
	}
	offer := WebRTCSessionDescription{Type: "offer", SDP: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=test\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 8\r\na=mid:0\r\na=sendonly\r\n"}
	if _, err := manager.WebRTCAnswer(t.Context(), "vto", "quality", offer); !errors.Is(err, ErrIntercomBusy) {
		t.Fatalf("second browser owner was not rejected: %v", err)
	}
	delete(manager.webrtcPeers, "owner")
}

func TestNativeTalkPreparationFailureReleasesTestToneOwnership(t *testing.T) {
	manager := New(config.MediaConfig{Enabled: true}, nativeTalkResolver{endpoint: "rtsp://127.0.0.1:1/cam/realmonitor", prepareError: errors.New("sensitive endpoint failure")}, zerolog.Nop(), nil)
	defer manager.Close()
	err := manager.PlayIntercomTestTone(t.Context(), "vto")
	if !errors.Is(err, ErrIntercomUnavailable) || strings.Contains(err.Error(), "sensitive") {
		t.Fatalf("unexpected preparation error: %v", err)
	}
	if len(manager.webrtcPeers) != 0 {
		t.Fatal("failed tone retained native talk ownership")
	}
}

func TestIntercomTestToneSendsAudioAndCancelsCleanly(t *testing.T) {
	server := newFakeTalkServer(t, base.StatusOK)
	manager := New(config.MediaConfig{Enabled: true}, nativeTalkResolver{endpoint: server.url}, zerolog.Nop(), nil)
	defer manager.Close()
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- manager.PlayIntercomTestTone(ctx, "vto") }()
	select {
	case packet := <-server.packets:
		if len(packet.Payload) != 1024 || bytes.Equal(packet.Payload, bytes.Repeat([]byte{0xd5}, 1024)) {
			t.Fatal("tone did not contain audio")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("test tone did not send audio")
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("cancel result=%v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("tone did not stop")
	}
	manager.mu.Lock()
	defer manager.mu.Unlock()
	if len(manager.webrtcPeers) != 0 {
		t.Fatal("canceled tone retained native ownership")
	}
}

func TestIntercomTestToneCompletesAndReleasesOwnership(t *testing.T) {
	server := newFakeTalkServer(t, base.StatusOK)
	manager := New(config.MediaConfig{Enabled: true}, nativeTalkResolver{endpoint: server.url}, zerolog.Nop(), nil)
	defer manager.Close()
	packetCount := 0
	packetDone := make(chan struct{})
	go func() {
		defer close(packetDone)
		for {
			select {
			case <-server.closed:
				for {
					select {
					case <-server.packets:
						packetCount++
					default:
						return
					}
				}
			case <-server.packets:
				packetCount++
			}
		}
	}()
	if err := manager.PlayIntercomTestTone(t.Context(), "vto"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-packetDone:
	case <-time.After(5 * time.Second):
		t.Fatal("tone connection did not close")
	}
	if packetCount != 24 {
		t.Fatalf("expected 24 padded G711 RTP packets for3 seconds, got%d", packetCount)
	}
	if len(manager.webrtcPeers) != 0 {
		t.Fatal("completed test tone retained talk ownership")
	}
}

func TestIntercomStatusWithExternalExportDoesNotRelockManager(t *testing.T) {
	manager := New(config.MediaConfig{Enabled: true, WebRTCUplinkTargets: []string{"udp://127.0.0.1:9000"}}, testResolver{}, zerolog.Nop(), nil)
	defer manager.Close()
	session := &webrtcSession{key: "peer", streamID: "vto", parent: manager, logger: zerolog.Nop(), ctx: t.Context(), cancel: func() {}}
	manager.webrtcPeers[session.key] = session
	done := make(chan struct{})
	go func() {
		defer close(done)
		statuses := manager.ListWorkers()
		if len(statuses) != 1 || !statuses[0].ExternalUplinkEnabled {
			t.Error("external exporter status lost its enabled default")
		}
		manager.removeWebRTCSession(session.key, session)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("worker status/removal deadlocked with external exporter configured")
	}
}

type fakeTalkServer struct {
	url       string
	packets   chan *rtp.Packet
	closed    chan struct{}
	mu        sync.Mutex
	setupPath string
	required  bool
	played    bool
}

func newFakeTalkServer(t *testing.T, setupStatus base.StatusCode) *fakeTalkServer {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	server := &fakeTalkServer{url: "rtsp://" + listener.Addr().String() + "/cam/realmonitor?channel=1&subtype=1", packets: make(chan *rtp.Packet, 8), closed: make(chan struct{})}
	go func() {
		defer close(server.closed)
		connection, err := listener.Accept()
		if err != nil {
			return
		}
		defer connection.Close()
		_ = connection.SetDeadline(time.Now().Add(10 * time.Second))
		reader := bufio.NewReader(connection)
		for {
			head, err := reader.Peek(1)
			if err != nil {
				return
			}
			if head[0] == '$' {
				var prefix [4]byte
				if _, err := io.ReadFull(reader, prefix[:]); err != nil {
					return
				}
				body := make([]byte, binary.BigEndian.Uint16(prefix[2:]))
				if _, err := io.ReadFull(reader, body); err != nil {
					return
				}
				if prefix[1]%2 == 0 {
					var packet rtp.Packet
					if packet.Unmarshal(body) == nil {
						server.packets <- &packet
					}
				}
				continue
			}
			var request base.Request
			if err := request.Unmarshal(reader); err != nil {
				return
			}
			response := base.Response{StatusCode: base.StatusOK, Header: base.Header{"CSeq": request.Header["CSeq"]}}
			switch request.Method {
			case base.Options:
				response.Header["Public"] = base.HeaderValue{"DESCRIBE, SETUP, PLAY, TEARDOWN, OPTIONS"}
			case base.Describe:
				server.mu.Lock()
				server.required = len(request.Header["Require"]) == 1 && request.Header["Require"][0] == "www.onvif.org/ver20/backchannel"
				server.mu.Unlock()
				response.Header["Content-Type"] = base.HeaderValue{"application/sdp"}
				response.Header["Content-Base"] = base.HeaderValue{"rtsp://" + listener.Addr().String() + "/talk-root/"}
				response.Body = []byte("v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=test\r\nc=IN IP4 127.0.0.1\r\nt=0 0\r\na=control:*\r\nm=audio 0 RTP/AVP 0\r\na=control:trackID=1\r\na=recvonly\r\nm=audio 0 RTP/AVP 8\r\na=control:trackID=5\r\na=sendonly\r\n")
			case base.Setup:
				server.mu.Lock()
				server.setupPath = request.URL.Path
				server.mu.Unlock()
				response.StatusCode = setupStatus
				response.Header["Transport"] = request.Header["Transport"]
				response.Header["Session"] = base.HeaderValue{"TALK;timeout=60"}
			case base.Play:
				server.mu.Lock()
				server.played = true
				server.mu.Unlock()
			case base.Teardown:
				return
			default:
				t.Errorf("unexpected RTSP method %s", request.Method)
				return
			}
			body, err := response.Marshal()
			if err != nil {
				t.Error(fmt.Errorf("marshal fake RTSP response: %w", err))
				return
			}
			if _, err = connection.Write(body); err != nil {
				return
			}
		}
	}()
	return server
}
