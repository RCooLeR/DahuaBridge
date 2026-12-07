package media

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strings"
	"time"

	"github.com/bluenviron/gortsplib/v5"
	"github.com/bluenviron/gortsplib/v5/pkg/base"
	"github.com/bluenviron/gortsplib/v5/pkg/description"
	"github.com/bluenviron/gortsplib/v5/pkg/format"
	"github.com/bluenviron/gortsplib/v5/pkg/liberrors"
	"github.com/bluenviron/mediacommon/v2/pkg/codecs/g711"
	"github.com/pion/rtp"
	"github.com/pion/sdp/v3"
	"github.com/pion/webrtc/v4"
)

var (
	ErrIntercomBusy             = errors.New("VTO talk channel is busy; close other talk sessions or previews holding the backchannel")
	ErrIntercomCodecUnsupported = errors.New("VTO talk requires browser PCMA or PCMU audio and a compatible door-station talk codec")
	ErrIntercomUnavailable      = errors.New("VTO did not advertise an audio backchannel")
)

const talkPacketBytes = 1024

// vtoBackchannel owns one ONVIF talk connection. Ordinary preview clients never
// request this channel: many VTOs allow only one backchannel owner at a time.
type vtoBackchannel struct {
	client      *gortsplib.Client
	media       *description.Media
	codec       format.Format
	queue       chan []byte
	stopContext func() bool
}

func sendingAudioMIDs(raw string) (map[string]bool, error) {
	var desc sdp.SessionDescription
	if err := desc.UnmarshalString(normalizeSDPForPion(raw)); err != nil {
		return nil, errors.New("invalid WebRTC offer SDP")
	}
	sessionDirection := "sendrecv"
	for _, attr := range desc.Attributes {
		switch attr.Key {
		case "sendonly", "recvonly", "inactive", "sendrecv":
			sessionDirection = attr.Key
		}
	}
	mids := make(map[string]bool)
	for _, media := range desc.MediaDescriptions {
		if media.MediaName.Media != "audio" || media.MediaName.Port.Value == 0 {
			continue
		}
		direction, mid := sessionDirection, ""
		for _, attr := range media.Attributes {
			switch attr.Key {
			case "mid":
				mid = attr.Value
			case "sendonly", "recvonly", "inactive", "sendrecv":
				direction = attr.Key
			}
		}
		if direction == "sendonly" || direction == "sendrecv" {
			mids[mid] = true
		}
	}
	return mids, nil
}

func preferTalkCodecs(peer *webrtc.PeerConnection, mids map[string]bool) error {
	preferences := []webrtc.RTPCodecParameters{
		{RTPCodecCapability: webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypePCMA, ClockRate: 8000, Channels: 1}, PayloadType: 8},
		{RTPCodecCapability: webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypePCMU, ClockRate: 8000, Channels: 1}, PayloadType: 0},
	}
	for _, transceiver := range peer.GetTransceivers() {
		if transceiver.Kind() != webrtc.RTPCodecTypeAudio || !mids[transceiver.Mid()] {
			continue
		}
		// Preview audio remains Opus on its separate receive-only offer line.
		if sender := transceiver.Sender(); sender != nil && sender.Track() != nil {
			return ErrIntercomCodecUnsupported
		}
		if err := transceiver.SetCodecPreferences(preferences); err != nil {
			return ErrIntercomCodecUnsupported
		}
	}
	return nil
}

func isTalkCodec(mime string, rate uint32, channels uint16) bool {
	return (strings.EqualFold(mime, webrtc.MimeTypePCMA) || strings.EqualFold(mime, webrtc.MimeTypePCMU)) && rate == 8000 && channels <= 1
}

func validateTalkOffer(raw string, mids map[string]bool) error {
	if len(mids) != 1 || mids[""] {
		return ErrIntercomCodecUnsupported
	}
	var desc sdp.SessionDescription
	if err := desc.UnmarshalString(normalizeSDPForPion(raw)); err != nil {
		return ErrIntercomCodecUnsupported
	}
	for _, media := range desc.MediaDescriptions {
		mid, _ := media.Attribute("mid")
		if !mids[mid] {
			continue
		}
		for _, payload := range media.MediaName.Formats {
			if payload == "8" || payload == "0" {
				return nil
			}
			for _, attr := range media.Attributes {
				if attr.Key == "rtpmap" && (strings.EqualFold(attr.Value, payload+" PCMA/8000") || strings.EqualFold(attr.Value, payload+" PCMA/8000/1") || strings.EqualFold(attr.Value, payload+" PCMU/8000") || strings.EqualFold(attr.Value, payload+" PCMU/8000/1")) {
					return nil
				}
			}
		}
	}
	return ErrIntercomCodecUnsupported
}

func openVTOBackchannel(sessionCtx, requestCtx context.Context, rawURL string) (*vtoBackchannel, error) {
	if err := sessionCtx.Err(); err != nil {
		return nil, err
	}
	if err := requestCtx.Err(); err != nil {
		return nil, err
	}
	u, err := base.ParseURL(rawURL)
	if err != nil || (u.Scheme != "rtsp" && u.Scheme != "rtsps") || u.Hostname() == "" {
		return nil, fmt.Errorf("%w: invalid endpoint", ErrIntercomUnavailable)
	}
	query, err := url.ParseQuery(u.RawQuery)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid endpoint query", ErrIntercomUnavailable)
	}
	query.Set("subtype", "0")
	query.Set("unicast", "true")
	query.Set("proto", "Onvif")
	u.RawQuery = query.Encode()
	port := u.Port()
	if port == "" {
		port = "554"
		if u.Scheme == "rtsps" {
			port = "322"
		}
	}
	endpointAddress := net.JoinHostPort(u.Hostname(), port)
	protocol := gortsplib.ProtocolTCP
	client := &gortsplib.Client{
		Scheme: u.Scheme, Host: u.Host, Protocol: &protocol,
		RequestBackChannels: true, ReadTimeout: 8 * time.Second, WriteTimeout: 8 * time.Second,
		DisableRTCPSenderReports: true,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			if !strings.EqualFold(address, endpointAddress) {
				return nil, errors.New("VTO talk redirect changed the configured endpoint")
			}
			return (&net.Dialer{Timeout: 8 * time.Second}).DialContext(ctx, network, address)
		},
	}
	if err := client.Start(); err != nil {
		return nil, talkStageError("connect", err)
	}
	stopSession := context.AfterFunc(sessionCtx, client.Close)
	stopRequest := context.AfterFunc(requestCtx, client.Close)
	defer stopRequest()
	succeeded := false
	defer func() {
		if !succeeded {
			stopSession()
			client.Close()
		}
	}()
	desc, _, err := client.Describe(u)
	if err != nil {
		return nil, talkStageError("describe", err)
	}
	media, codec := selectTalkFormat(desc)
	if media == nil {
		return nil, ErrIntercomUnavailable
	}
	if codec == nil {
		return nil, ErrIntercomCodecUnsupported
	}
	if _, err := client.Setup(desc.BaseURL, media, 0, 0); err != nil {
		return nil, talkStageError("setup", err)
	}
	if _, err := client.Play(nil); err != nil {
		return nil, talkStageError("play", err)
	}
	if sessionCtx.Err() != nil {
		return nil, sessionCtx.Err()
	}
	if requestCtx.Err() != nil {
		return nil, requestCtx.Err()
	}
	succeeded = true
	return &vtoBackchannel{client: client, media: media, codec: codec, queue: make(chan []byte, 16), stopContext: stopSession}, nil
}

func (b *vtoBackchannel) close() {
	b.stopContext()
	b.client.Close()
}

func selectTalkFormat(desc *description.Session) (*description.Media, format.Format) {
	var backchannel *description.Media
	for rank := 0; rank < 3; rank++ {
		for _, media := range desc.Medias {
			if !media.IsBackChannel || media.Type != description.MediaTypeAudio {
				continue
			}
			backchannel = media
			for _, codec := range media.Formats {
				switch codec := codec.(type) {
				case *format.G711:
					if codec.SampleRate == 8000 && codec.ChannelCount == 1 && ((!codec.MULaw && rank == 0) || (codec.MULaw && rank == 1)) {
						return media, codec
					}
				case *format.LPCM:
					if rank == 2 && codec.BitDepth == 16 && codec.ChannelCount == 1 && codec.SampleRate >= 8000 && codec.SampleRate <= 48000 && codec.SampleRate%8000 == 0 {
						return media, codec
					}
				}
			}
		}
	}
	return backchannel, nil
}

func talkStageError(stage string, err error) error {
	var status liberrors.ErrClientBadStatusCode
	if errors.As(err, &status) {
		if status.Code == base.StatusUnauthorized {
			return fmt.Errorf("%w: authentication refused; check ONVIF credentials", ErrIntercomUnavailable)
		}
		if status.Code == base.StatusNotFound || status.Code == base.StatusNotEnoughBandwidth || status.Code == base.StatusServiceUnavailable {
			return ErrIntercomBusy
		}
		return fmt.Errorf("%w: %s refused (RTSP %d)", ErrIntercomUnavailable, stage, status.Code)
	}
	// Library errors may embed an endpoint or credentials. Keep them private.
	return fmt.Errorf("%w: %s failed", ErrIntercomUnavailable, stage)
}

func (b *vtoBackchannel) feed(payload []byte, mime string) {
	if len(payload) == 0 || len(payload) > 4096 {
		return
	}
	encoded := encodeTalkPayload(payload, mime, b.codec)
	bytesPerSample := 1
	if _, ok := b.codec.(*format.LPCM); ok {
		bytesPerSample = 2
	}
	frameBytes := b.codec.ClockRate() * bytesPerSample / 50
	// Queue at most sixteen 20ms frames regardless of browser RTP packet size.
	for len(encoded) > 0 {
		count := min(len(encoded), frameBytes)
		frame := encoded[:count]
		encoded = encoded[count:]
		select {
		case b.queue <- frame:
			continue
		default:
		}
		select {
		case <-b.queue:
		default:
		}
		select {
		case b.queue <- frame:
		default:
		}
	}
}

func encodeTalkPayload(payload []byte, mime string, output format.Format) []byte {
	if codec, ok := output.(*format.G711); ok && (codec.MULaw == strings.EqualFold(mime, webrtc.MimeTypePCMU)) {
		return append([]byte(nil), payload...)
	}
	var pcm []byte
	if strings.EqualFold(mime, webrtc.MimeTypePCMU) {
		var samples g711.Mulaw
		samples.Unmarshal(payload)
		pcm = samples
	} else {
		var samples g711.Alaw
		samples.Unmarshal(payload)
		pcm = samples
	}
	switch codec := output.(type) {
	case *format.G711:
		if codec.MULaw {
			encoded, _ := g711.Mulaw(pcm).Marshal()
			return encoded
		}
		encoded, _ := g711.Alaw(pcm).Marshal()
		return encoded
	case *format.LPCM:
		factor := codec.SampleRate / 8000
		if factor == 1 {
			return pcm
		}
		output := make([]byte, len(pcm)*factor)
		for i := 0; i < len(pcm)/2; i++ {
			a := int(int16(binary.BigEndian.Uint16(pcm[i*2:])))
			next := a
			if (i+1)*2 < len(pcm) {
				next = int(int16(binary.BigEndian.Uint16(pcm[(i+1)*2:])))
			}
			for sub := 0; sub < factor; sub++ {
				binary.BigEndian.PutUint16(output[(i*factor+sub)*2:], uint16(int16(a+(next-a)*sub/factor)))
			}
		}
		return output
	}
	return nil
}

func (b *vtoBackchannel) run(ctx context.Context, sent func()) error {
	defer b.client.Close()
	defer b.stopContext()
	var seed [6]byte
	if _, err := rand.Read(seed[:]); err != nil {
		return errors.New("initialize VTO talk RTP failed")
	}
	seq, ssrc := binary.BigEndian.Uint16(seed[:2]), binary.BigEndian.Uint32(seed[2:])
	bytesPerSample := 1
	if _, ok := b.codec.(*format.LPCM); ok {
		bytesPerSample = 2
	}
	packetDuration := time.Second * time.Duration(talkPacketBytes/bytesPerSample) / time.Duration(b.codec.ClockRate())
	buffer := make([]byte, 0, talkPacketBytes*2)
	nextSend := time.Time{}
	finishing := false
	for {
		for len(buffer) < talkPacketBytes {
			if finishing {
				if len(buffer) == 0 {
					return nil
				}
				silence := byte(0)
				if codec, ok := b.codec.(*format.G711); ok {
					silence = 0xd5
					if codec.MULaw {
						silence = 0xff
					}
				}
				buffer = append(buffer, bytes.Repeat([]byte{silence}, talkPacketBytes-len(buffer))...)
				break
			}
			select {
			case <-ctx.Done():
				return nil
			case data, ok := <-b.queue:
				if !ok {
					finishing = true
				} else {
					buffer = append(buffer, data...)
				}
			}
		}
		if delay := time.Until(nextSend); delay > 0 {
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil
			case <-timer.C:
			}
		}
		packet := &rtp.Packet{Header: rtp.Header{Version: 2, Marker: true, PayloadType: b.codec.PayloadType(), SequenceNumber: seq, SSRC: ssrc}, Payload: append([]byte(nil), buffer[:talkPacketBytes]...)}
		// Dahua/go2rtc compatibility uses 1024-byte packets, marker set, and a
		// zero RTP timestamp. Speech is paced by its negotiated sample rate.
		if err := b.client.WritePacketRTP(b.media, packet); err != nil {
			return talkStageError("send", err)
		}
		seq++
		buffer = buffer[talkPacketBytes:]
		sent()
		now := time.Now()
		if nextSend.IsZero() || now.Sub(nextSend) > packetDuration {
			nextSend = now
		}
		nextSend = nextSend.Add(packetDuration)
		if finishing && len(buffer) == 0 {
			timer := time.NewTimer(packetDuration)
			select {
			case <-ctx.Done():
				timer.Stop()
			case <-timer.C:
			}
			return nil
		}
	}
}
