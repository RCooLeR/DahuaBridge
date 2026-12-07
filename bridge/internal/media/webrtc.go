package media

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
	"uuid"

	"RCooLeR/DahuaBridge/internal/config"
	"RCooLeR/DahuaBridge/internal/streams"
	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
	"github.com/rs/zerolog"
)

type webrtcSession struct {
	key         string
	streamID    string
	profileName string
	profile     streams.Profile
	parent      *Manager
	logger      zerolog.Logger

	ctx    context.Context
	cancel context.CancelFunc

	mu                     sync.Mutex
	startedAt              time.Time
	lastAccessAt           time.Time
	lastError              error
	activeAttempt          ffmpegStartAttempt
	cmd                    *exec.Cmd
	processID              int
	peer                   *webrtc.PeerConnection
	hasAudio               bool
	uplinkActive           bool
	uplinkCodec            string
	uplinkPackets          uint64
	uplinkTargetCount      int
	uplinkForwardedPackets uint64
	uplinkForwardErrors    uint64
	wantsNativeTalk        bool
	nativeTalk             *vtoBackchannel
	nativeTalkReceiving    bool
}

type uplinkForwarder struct {
	target string
	conn   *net.UDPConn
}

func (m *Manager) WebRTCAnswer(ctx context.Context, streamID string, profileName string, offer WebRTCSessionDescription) (WebRTCSessionDescription, error) {
	if !m.Enabled() {
		return WebRTCSessionDescription{}, errors.New("media layer is disabled")
	}

	entry, profile, resolvedProfileName, err := m.resolveStream(streamID, profileName)
	if err != nil {
		return WebRTCSessionDescription{}, err
	}
	talkMIDs, err := sendingAudioMIDs(offer.SDP)
	if err != nil {
		return WebRTCSessionDescription{}, err
	}
	wantsNativeTalk := profile.NativeTalkURL != "" && len(talkMIDs) > 0
	if wantsNativeTalk {
		if err := validateTalkOffer(offer.SDP, talkMIDs); err != nil {
			return WebRTCSessionDescription{}, err
		}
	}

	key := entry.ID + ":" + resolvedProfileName + ":webrtc:" + uuid.NewV7().String()
	sessionCtx, cancel := context.WithCancel(m.context())
	session := &webrtcSession{
		key:             key,
		streamID:        entry.ID,
		profileName:     resolvedProfileName,
		profile:         profile,
		wantsNativeTalk: wantsNativeTalk,
		parent:          m,
		logger: m.logger.With().
			Str("stream_id", entry.ID).
			Str("profile", resolvedProfileName).
			Str("format", "webrtc").
			Logger(),
		ctx:          sessionCtx,
		cancel:       cancel,
		lastAccessAt: time.Now(),
	}

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		cancel()
		return WebRTCSessionDescription{}, ErrManagerClosed
	}
	if wantsNativeTalk {
		for _, existing := range m.webrtcPeers {
			if existing.streamID == entry.ID && existing.wantsNativeTalk && existing.ctx.Err() == nil {
				m.mu.Unlock()
				cancel()
				return WebRTCSessionDescription{}, ErrIntercomBusy
			}
		}
	}
	if profile.MediaGeneration != m.streamGenerations[entry.ID] {
		m.mu.Unlock()
		cancel()
		return WebRTCSessionDescription{}, ErrStreamSourceChanged
	}
	if m.cfg.MaxWorkers > 0 && m.activeWorkerCountLocked() >= m.cfg.MaxWorkers {
		err := fmt.Errorf("%w: %d active, max %d", ErrWorkerLimitReached, m.activeWorkerCountLocked(), m.cfg.MaxWorkers)
		m.mu.Unlock()
		if m.metrics != nil {
			m.metrics.ObserveMediaStart(entry.ID, resolvedProfileName, err)
		}
		cancel()
		return WebRTCSessionDescription{}, err
	}
	m.webrtcPeers[key] = session
	m.wg.Add(1)
	defer m.wg.Done()
	m.setMediaWorkerCountLocked()
	m.logWorkerInventoryLocked("added", session.status(m.intercomUplinkEnabledLocked(session.streamID)))
	if m.metrics != nil {
		m.metrics.SetMediaViewers(entry.ID, resolvedProfileName, 1)
	}
	m.mu.Unlock()

	answer, err := session.start(ctx, offer)
	if err != nil {
		if m.metrics != nil {
			m.metrics.ObserveMediaStart(entry.ID, resolvedProfileName, err)
		}
		session.cancel()
		m.removeWebRTCSession(key, session)
		return WebRTCSessionDescription{}, err
	}

	if m.metrics != nil {
		m.metrics.ObserveMediaStart(entry.ID, resolvedProfileName, nil)
	}
	return answer, nil
}

func (s *webrtcSession) start(ctx context.Context, offer WebRTCSessionDescription) (WebRTCSessionDescription, error) {
	remoteDescription, err := toPionSessionDescription(offer)
	if err != nil {
		return WebRTCSessionDescription{}, err
	}
	if s.wantsNativeTalk {
		if preparer, ok := s.parent.resolver.(interface {
			PrepareNativeTalk(context.Context, string) error
		}); ok {
			if err := preparer.PrepareNativeTalk(ctx, s.streamID); err != nil {
				return WebRTCSessionDescription{}, fmt.Errorf("%w: codec preparation failed", ErrIntercomUnavailable)
			}
		}
		talk, err := openVTOBackchannel(s.ctx, ctx, s.profile.NativeTalkURL)
		if err != nil {
			return WebRTCSessionDescription{}, err
		}
		s.nativeTalk = talk
		if !s.parent.runTask(func() { <-s.ctx.Done(); talk.close() }) {
			talk.close()
			return WebRTCSessionDescription{}, ErrManagerClosed
		}
	}

	videoConn, err := listenLocalRTP()
	if err != nil {
		return WebRTCSessionDescription{}, fmt.Errorf("open local rtp socket: %w", err)
	}
	videoPort := udpPort(videoConn.LocalAddr())
	includeAudio := s.parent.shouldIncludeSourceAudio(s.profile, s.logger)
	var audioConn *net.UDPConn
	audioPort := 0
	if includeAudio {
		audioConn, err = listenLocalRTP()
		if err != nil {
			_ = videoConn.Close()
			return WebRTCSessionDescription{}, fmt.Errorf("open local audio rtp socket: %w", err)
		}
		audioPort = udpPort(audioConn.LocalAddr())
	}
	s.logger.Debug().
		Bool("include_audio", includeAudio).
		Int("video_port", videoPort).
		Int("audio_port", audioPort).
		Msg("starting webrtc session")

	peerConnection, tracks, err := newPeerConnection(s.parent.WebRTCICEServers(), includeAudio, webrtcH264CodecCapability(s.profile, s.parent.cfg))
	if err != nil {
		_ = videoConn.Close()
		if audioConn != nil {
			_ = audioConn.Close()
		}
		return WebRTCSessionDescription{}, err
	}

	s.mu.Lock()
	s.startedAt = time.Now()
	s.peer = peerConnection
	s.mu.Unlock()

	peerConnection.OnConnectionStateChange(func(state webrtc.PeerConnectionState) {
		s.touch()
		s.logger.Debug().Str("state", state.String()).Msg("webrtc peer state changed")
		switch state {
		case webrtc.PeerConnectionStateFailed, webrtc.PeerConnectionStateDisconnected, webrtc.PeerConnectionStateClosed:
			s.cancel()
		}
	})
	peerConnection.OnTrack(func(track *webrtc.TrackRemote, _ *webrtc.RTPReceiver) {
		s.touch()
		if track == nil || track.Kind() != webrtc.RTPCodecTypeAudio {
			return
		}

		s.mu.Lock()
		if s.nativeTalk != nil {
			if s.nativeTalkReceiving {
				s.mu.Unlock()
				s.setError(ErrIntercomBusy)
				s.cancel()
				return
			}
			s.nativeTalkReceiving = true
		}
		s.uplinkActive = true
		s.uplinkCodec = strings.TrimSpace(track.Codec().MimeType)
		s.mu.Unlock()

		s.parent.runTask(func() { s.receiveIncomingAudio(track) })
	})

	gatherComplete := webrtc.GatheringCompletePromise(peerConnection)
	if err := peerConnection.SetRemoteDescription(remoteDescription); err != nil {
		_ = peerConnection.Close()
		_ = videoConn.Close()
		if audioConn != nil {
			_ = audioConn.Close()
		}
		return WebRTCSessionDescription{}, fmt.Errorf("set remote description: %w", err)
	}
	if s.nativeTalk != nil {
		mids, _ := sendingAudioMIDs(offer.SDP)
		if err := preferTalkCodecs(peerConnection, mids); err != nil {
			_ = peerConnection.Close()
			_ = videoConn.Close()
			if audioConn != nil {
				_ = audioConn.Close()
			}
			return WebRTCSessionDescription{}, err
		}
	}

	answer, err := peerConnection.CreateAnswer(nil)
	if err != nil {
		_ = peerConnection.Close()
		_ = videoConn.Close()
		if audioConn != nil {
			_ = audioConn.Close()
		}
		return WebRTCSessionDescription{}, fmt.Errorf("create answer: %w", err)
	}
	if err := peerConnection.SetLocalDescription(answer); err != nil {
		_ = peerConnection.Close()
		_ = videoConn.Close()
		if audioConn != nil {
			_ = audioConn.Close()
		}
		return WebRTCSessionDescription{}, fmt.Errorf("set local description: %w", err)
	}

	select {
	case <-s.ctx.Done():
		_ = peerConnection.Close()
		_ = videoConn.Close()
		if audioConn != nil {
			_ = audioConn.Close()
		}
		return WebRTCSessionDescription{}, s.ctx.Err()
	case <-ctx.Done():
		_ = peerConnection.Close()
		_ = videoConn.Close()
		if audioConn != nil {
			_ = audioConn.Close()
		}
		return WebRTCSessionDescription{}, ctx.Err()
	case <-gatherComplete:
	}

	for _, sender := range tracks.senders {
		s.parent.wg.Go(func() { drainRTCP(s.ctx, sender) })
	}
	s.parent.wg.Go(func() { s.forwardRTP(videoConn, tracks.video) })
	if audioConn != nil && tracks.audio != nil {
		s.parent.wg.Go(func() { s.forwardRTP(audioConn, tracks.audio) })
	}
	cmd, err := s.startFFmpeg(videoPort, audioPort, includeAudio, videoConn, audioConn)
	if err != nil {
		_ = peerConnection.Close()
		_ = videoConn.Close()
		if audioConn != nil {
			_ = audioConn.Close()
		}
		return WebRTCSessionDescription{}, err
	}

	s.mu.Lock()
	s.cmd = cmd
	s.mu.Unlock()

	s.parent.wg.Go(s.closePeerOnCancel)
	s.logger.Debug().Bool("include_audio", includeAudio).Msg("webrtc session started")

	localDescription := peerConnection.LocalDescription()
	if localDescription == nil {
		return WebRTCSessionDescription{}, errors.New("local description is not available")
	}

	return WebRTCSessionDescription{
		Type: localDescription.Type.String(),
		SDP:  localDescription.SDP,
	}, nil
}

type webrtcTracks struct {
	video   *webrtc.TrackLocalStaticRTP
	audio   *webrtc.TrackLocalStaticRTP
	senders []*webrtc.RTPSender
}

func newPeerConnection(iceServers []WebRTCICEServer, includeAudio bool, videoCapability webrtc.RTPCodecCapability) (*webrtc.PeerConnection, webrtcTracks, error) {
	mediaEngine := &webrtc.MediaEngine{}
	if err := mediaEngine.RegisterDefaultCodecs(); err != nil {
		return nil, webrtcTracks{}, fmt.Errorf("register webrtc codecs: %w", err)
	}

	api := webrtc.NewAPI(webrtc.WithMediaEngine(mediaEngine))
	peerConnection, err := api.NewPeerConnection(webrtc.Configuration{
		ICEServers: toPionICEServers(iceServers),
	})
	if err != nil {
		return nil, webrtcTracks{}, fmt.Errorf("create peer connection: %w", err)
	}

	videoTrack, err := webrtc.NewTrackLocalStaticRTP(videoCapability, "video", "dahuabridge")
	if err != nil {
		_ = peerConnection.Close()
		return nil, webrtcTracks{}, fmt.Errorf("create video track: %w", err)
	}

	videoSender, err := peerConnection.AddTrack(videoTrack)
	if err != nil {
		_ = peerConnection.Close()
		return nil, webrtcTracks{}, fmt.Errorf("add video track: %w", err)
	}

	var audioTrack *webrtc.TrackLocalStaticRTP
	if includeAudio {
		audioTrack, err = webrtc.NewTrackLocalStaticRTP(webrtc.RTPCodecCapability{
			MimeType:  webrtc.MimeTypeOpus,
			ClockRate: 48000,
			Channels:  2,
		}, "audio", "dahuabridge")
		if err != nil {
			_ = peerConnection.Close()
			return nil, webrtcTracks{}, fmt.Errorf("create audio track: %w", err)
		}

		audioSender, err := peerConnection.AddTrack(audioTrack)
		if err != nil {
			_ = peerConnection.Close()
			return nil, webrtcTracks{}, fmt.Errorf("add audio track: %w", err)
		}
		return peerConnection, webrtcTracks{
			video:   videoTrack,
			audio:   audioTrack,
			senders: []*webrtc.RTPSender{videoSender, audioSender},
		}, nil
	}

	return peerConnection, webrtcTracks{
		video:   videoTrack,
		audio:   audioTrack,
		senders: []*webrtc.RTPSender{videoSender},
	}, nil
}

func webrtcH264CodecCapability(profile streams.Profile, cfg config.MediaConfig) webrtc.RTPCodecCapability {
	return webrtc.RTPCodecCapability{
		MimeType:    webrtc.MimeTypeH264,
		ClockRate:   90000,
		SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e0" + webrtcH264LevelID(profile, cfg),
	}
}

func webrtcH264EncoderLevel(profile streams.Profile, cfg config.MediaConfig) string {
	switch webrtcH264LevelID(profile, cfg) {
	case "28":
		return "4.0"
	case "2a":
		return "4.2"
	case "32":
		return "5.0"
	case "33":
		return "5.1"
	case "34":
		return "5.2"
	default:
		return "3.1"
	}
}

func webrtcH264LevelID(profile streams.Profile, cfg config.MediaConfig) string {
	width, height := resolvedOutputDimensions(profile.SourceWidth, profile.SourceHeight, cfg.ScaleWidth)
	frameRate := profile.FrameRate
	if frameRate <= 0 {
		frameRate = cfg.FrameRate
	}
	if frameRate <= 0 {
		frameRate = 5
	}
	return h264LevelIDForOutput(width, height, frameRate)
}

func h264LevelIDForOutput(width int, height int, frameRate int) string {
	if width <= 0 || height <= 0 {
		return "1f"
	}
	if frameRate <= 0 {
		frameRate = 5
	}

	macroblocks := ceilDiv(width, 16) * ceilDiv(height, 16)
	macroblocksPerSecond := macroblocks * frameRate
	levels := []struct {
		id      string
		maxFS   int
		maxMBPS int
	}{
		{id: "1f", maxFS: 3600, maxMBPS: 108000},
		{id: "28", maxFS: 8192, maxMBPS: 245760},
		{id: "2a", maxFS: 8704, maxMBPS: 522240},
		{id: "32", maxFS: 22080, maxMBPS: 589824},
		{id: "33", maxFS: 36864, maxMBPS: 983040},
		{id: "34", maxFS: 36864, maxMBPS: 2073600},
	}
	for _, level := range levels {
		if macroblocks <= level.maxFS && macroblocksPerSecond <= level.maxMBPS {
			return level.id
		}
	}
	return "34"
}

func ceilDiv(value int, divisor int) int {
	if divisor <= 0 {
		return 0
	}
	return (value + divisor - 1) / divisor
}

func (s *webrtcSession) startFFmpeg(videoPort int, audioPort int, includeAudio bool, conns ...*net.UDPConn) (*exec.Cmd, error) {
	type webrtcFFmpegAttempt struct {
		ffmpegStartAttempt
		includeAudio bool
	}

	baseAttempts := buildFFmpegStartAttempts(s.parent.cfg)
	attempts := make([]webrtcFFmpegAttempt, 0, len(baseAttempts)+1)
	for _, attempt := range baseAttempts {
		attempts = append(attempts, webrtcFFmpegAttempt{
			ffmpegStartAttempt: attempt,
			includeAudio:       includeAudio,
		})
	}
	probeWindow := 1500 * time.Millisecond
	if s.parent.cfg.StartTimeout > 0 && s.parent.cfg.StartTimeout < probeWindow {
		probeWindow = s.parent.cfg.StartTimeout
	}
	if probeWindow < 250*time.Millisecond {
		probeWindow = 250 * time.Millisecond
	}

	for index, attempt := range attempts {
		if index > 0 {
			s.logger.Debug().
				Bool("hwaccel", attempt.useHWAccel).
				Str("input_preset", attempt.inputPreset).
				Msg("starting webrtc fallback attempt")
		}

		args := s.buildFFmpegArgs(videoPort, audioPort, attempt.ffmpegStartAttempt, attempt.includeAudio)
		outputWidth, outputHeight := resolvedOutputDimensions(s.profile.SourceWidth, s.profile.SourceHeight, s.parent.cfg.ScaleWidth)
		s.logger.Debug().
			Bool("hwaccel", attempt.useHWAccel).
			Bool("include_audio", attempt.includeAudio).
			Str("input_preset", attempt.inputPreset).
			Str("source_video_codec", s.profile.VideoCodec).
			Str("source_audio_codec", s.profile.AudioCodec).
			Int("source_width", s.profile.SourceWidth).
			Int("source_height", s.profile.SourceHeight).
			Str("output_video_codec", "H.264").
			Str("output_video_encoder", workerH264EncoderLabel(s.parent.cfg, attempt.useHWAccel)).
			Str("output_audio_codec", conditionalCodec(attempt.includeAudio, "Opus")).
			Int("output_width", outputWidth).
			Int("output_height", outputHeight).
			Str("rtsp_transport", firstNonEmpty(s.profile.RTSPTransport, "tcp")).
			Strs("ffmpeg_args", redactFFmpegArgs(args)).
			Msg("starting webrtc ffmpeg")
		cmd := exec.CommandContext(s.ctx, s.parent.cfg.FFmpegPath, args...)
		stderr, err := cmd.StderrPipe()
		if err != nil {
			return nil, fmt.Errorf("ffmpeg stderr pipe: %w", err)
		}
		if err := cmd.Start(); err != nil {
			_ = stderr.Close()
			if index < len(attempts)-1 {
				s.logger.Warn().
					Bool("hwaccel", attempt.useHWAccel).
					Str("input_preset", attempt.inputPreset).
					Err(err).
					Msg("webrtc ffmpeg attempt failed")
				continue
			}
			return nil, fmt.Errorf("start ffmpeg: %w", err)
		}
		s.mu.Lock()
		s.processID = cmd.Process.Pid
		s.mu.Unlock()
		s.logger.Debug().
			Bool("hwaccel", attempt.useHWAccel).
			Bool("include_audio", attempt.includeAudio).
			Str("input_preset", attempt.inputPreset).
			Str("source_video_codec", s.profile.VideoCodec).
			Str("source_audio_codec", s.profile.AudioCodec).
			Int("source_width", s.profile.SourceWidth).
			Int("source_height", s.profile.SourceHeight).
			Str("output_video_codec", "H.264").
			Str("output_video_encoder", workerH264EncoderLabel(s.parent.cfg, attempt.useHWAccel)).
			Str("output_audio_codec", conditionalCodec(attempt.includeAudio, "Opus")).
			Int("output_width", outputWidth).
			Int("output_height", outputHeight).
			Msg("webrtc ffmpeg started")

		waitDone := make(chan error, 1)
		stderrDone := drainFFmpegStderr(stderr, 64*1024)
		go func() {
			waitDone <- cmd.Wait()
		}()

		timer := time.NewTimer(probeWindow)
		select {
		case <-s.ctx.Done():
			timer.Stop()
			<-waitDone
			<-stderrDone
			return nil, s.ctx.Err()
		case err := <-waitDone:
			timer.Stop()
			stderrText := <-stderrDone
			if errors.Is(s.ctx.Err(), context.Canceled) {
				return nil, s.ctx.Err()
			}
			if stderrText != "" {
				s.logger.Debug().
					Bool("hwaccel", attempt.useHWAccel).
					Bool("include_audio", attempt.includeAudio).
					Str("input_preset", attempt.inputPreset).
					Str("ffmpeg_stderr", stderrText).
					Msg("webrtc ffmpeg stderr")
			}
			if attempt.includeAudio && isOptionalAudioOutputFailure(stderrText) {
				retryAttempt := webrtcFFmpegAttempt{
					ffmpegStartAttempt: attempt.ffmpegStartAttempt,
					includeAudio:       false,
				}
				attempts = append(attempts[:index+1], append([]webrtcFFmpegAttempt{retryAttempt}, attempts[index+1:]...)...)
				s.logger.Debug().
					Bool("hwaccel", attempt.useHWAccel).
					Str("input_preset", attempt.inputPreset).
					Msg("retrying webrtc ffmpeg without audio output")
				continue
			}
			if index < len(attempts)-1 {
				attemptErr := err
				if attemptErr == nil {
					attemptErr = errors.New("ffmpeg exited during startup probe")
				}
				if stderrText != "" {
					attemptErr = fmt.Errorf("%w: %s", attemptErr, stderrText)
				}
				s.logger.Warn().
					Bool("hwaccel", attempt.useHWAccel).
					Bool("include_audio", attempt.includeAudio).
					Str("input_preset", attempt.inputPreset).
					Err(attemptErr).
					Msg("webrtc ffmpeg attempt failed")
				continue
			}
			s.parent.reportLiveSourceFailure(s.ctx, s.streamID, s.profile)
			if err != nil {
				if stderrText != "" {
					err = fmt.Errorf("%w: %s", err, stderrText)
				}
				return nil, err
			}
			if stderrText != "" {
				return nil, errors.New(stderrText)
			}
			return nil, errors.New("webrtc ffmpeg exited before producing media")
		case <-timer.C:
			s.logger.Debug().
				Bool("hwaccel", attempt.useHWAccel).
				Bool("include_audio", attempt.includeAudio).
				Str("input_preset", attempt.inputPreset).
				Msg("webrtc ffmpeg startup probe passed")
			s.mu.Lock()
			s.activeAttempt = attempt.ffmpegStartAttempt
			s.hasAudio = attempt.includeAudio
			s.mu.Unlock()
			s.parent.wg.Go(func() { s.waitForFFmpeg(cmd, waitDone, stderrDone, attempt.ffmpegStartAttempt, conns...) })
			return cmd, nil
		}
	}

	return nil, errors.New("failed to start webrtc ffmpeg")
}

func (s *webrtcSession) buildFFmpegArgs(videoPort int, audioPort int, attempt ffmpegStartAttempt, includeAudio bool) []string {
	frameRate := s.parent.cfg.FrameRate
	if s.profile.FrameRate > 0 {
		frameRate = s.profile.FrameRate
	}
	gopSize := maxInt(frameRate, frameRate*2)

	args := []string{
		"-hide_banner",
		"-loglevel", ffmpegLogLevel(s.parent.cfg),
	}
	args = appendInputHWAccelArgs(args, s.parent.cfg, attempt.useHWAccel)
	args = append(args, buildInputArgsWithWallclock(s.profile, attempt.inputPreset, s.profile.UseWallclockAsTimestamps)...)
	if playbackDuration, ok := playbackDurationFromProfile(s.profile); ok {
		args = append(args, "-t", formatFFmpegSeconds(playbackDuration))
	}
	if s.parent.cfg.Threads > 0 {
		args = append(args, "-threads", strconv.Itoa(s.parent.cfg.Threads))
	}
	args = append(args,
		"-map", "0:v:0",
	)
	args = appendVideoEncoderArgs(args, s.parent.cfg, attempt.useHWAccel, gopSize, "ultrafast")
	args = append(args, "-level:v", webrtcH264EncoderLevel(s.profile, s.parent.cfg))
	args = appendVideoFilterArgs(args, s.parent.cfg, s.parent.cfg.ScaleWidth, s.profile, attempt.useHWAccel, frameRate)
	args = append(args,
		"-f", "rtp",
		fmt.Sprintf("rtp://127.0.0.1:%d?pkt_size=1200", videoPort),
	)
	if includeAudio {
		args = append(args,
			"-map", "0:a:0?",
			"-vn",
			"-c:a", "libopus",
			"-ac", "2",
			"-ar", "48000",
			"-application", "lowdelay",
			"-frame_duration", "20",
			"-f", "rtp",
			fmt.Sprintf("rtp://127.0.0.1:%d?pkt_size=1200", audioPort),
		)
	}
	return args
}

func (s *webrtcSession) forwardRTP(conn *net.UDPConn, track *webrtc.TrackLocalStaticRTP) {
	defer conn.Close()
	if track == nil {
		return
	}

	buffer := make([]byte, 1600)
	packetReceived := false
	for {
		if err := conn.SetReadDeadline(time.Now().Add(500 * time.Millisecond)); err != nil {
			if s.ctx.Err() != nil {
				return
			}
			s.setError(fmt.Errorf("set rtp read deadline: %w", err))
			s.cancel()
			return
		}

		n, _, err := conn.ReadFromUDP(buffer)
		if err != nil {
			if s.ctx.Err() != nil {
				return
			}
			if netErr, ok := err.(net.Error); ok && netErr.Timeout() {
				continue
			}
			s.setError(fmt.Errorf("read webrtc rtp: %w", err))
			s.cancel()
			return
		}

		var packet rtp.Packet
		if err := packet.Unmarshal(buffer[:n]); err != nil {
			continue
		}
		packetReceived = true
		if err := track.WriteRTP(&packet); err != nil {
			if s.ctx.Err() != nil {
				return
			}
			s.setError(fmt.Errorf("write webrtc rtp: %w", err))
			s.cancel()
			return
		}
		if track.Kind() == webrtc.RTPCodecTypeAudio && packetReceived {
			s.mu.Lock()
			s.hasAudio = true
			s.mu.Unlock()
		}
		s.touch()
	}
}

func (s *webrtcSession) receiveIncomingAudio(track *webrtc.TrackRemote) {
	forwarders := newUplinkForwarders(s.parent.cfg.WebRTCUplinkTargets, s.logger)
	defer closeUplinkForwarders(forwarders)

	s.mu.Lock()
	s.uplinkTargetCount = len(forwarders)
	if s.nativeTalk != nil {
		s.uplinkTargetCount++
	}
	s.mu.Unlock()
	if s.nativeTalk != nil {
		// A microphone track ending must release the exclusive device channel,
		// even if the browser keeps its preview peer connection alive.
		defer s.cancel()
		if !isTalkCodec(track.Codec().MimeType, track.Codec().ClockRate, track.Codec().Channels) {
			s.setError(ErrIntercomCodecUnsupported)
			s.cancel()
			return
		}
		s.parent.runTask(func() {
			if err := s.nativeTalk.run(s.ctx, func() {
				s.mu.Lock()
				s.uplinkForwardedPackets++
				s.mu.Unlock()
			}); err != nil && s.ctx.Err() == nil {
				s.mu.Lock()
				s.uplinkForwardErrors++
				s.mu.Unlock()
				s.setError(err)
				s.cancel()
			}
		})
	}

	for {
		if s.ctx.Err() != nil {
			return
		}

		packet, _, err := track.ReadRTP()
		if err != nil {
			if s.ctx.Err() != nil {
				return
			}
			if !errors.Is(err, io.EOF) {
				s.setError(fmt.Errorf("read incoming webrtc audio: %w", err))
			}
			return
		}
		if packet == nil {
			continue
		}

		s.mu.Lock()
		s.uplinkActive = true
		s.uplinkPackets++
		s.mu.Unlock()
		s.forwardIncomingAudioPacket(forwarders, packet)
		if s.nativeTalk != nil {
			s.nativeTalk.feed(packet.Payload, track.Codec().MimeType)
		}
		s.touch()
	}
}

func (s *webrtcSession) forwardIncomingAudioPacket(forwarders []*uplinkForwarder, packet *rtp.Packet) {
	if len(forwarders) == 0 || packet == nil {
		return
	}
	if !s.parent.IntercomUplinkEnabled(s.streamID) {
		return
	}

	payload, err := packet.Marshal()
	if err != nil {
		s.mu.Lock()
		s.uplinkForwardErrors++
		s.mu.Unlock()
		s.logger.Warn().Err(err).Msg("marshal incoming audio rtp for uplink forwarding failed")
		return
	}

	for _, forwarder := range forwarders {
		if forwarder == nil || forwarder.conn == nil {
			continue
		}
		if _, err := forwarder.conn.Write(payload); err != nil {
			s.mu.Lock()
			s.uplinkForwardErrors++
			s.mu.Unlock()
			s.logger.Warn().Err(err).Str("target", forwarder.target).Msg("forward incoming audio rtp to uplink target failed")
			continue
		}
		s.mu.Lock()
		s.uplinkForwardedPackets++
		s.mu.Unlock()
	}
}

func (s *webrtcSession) closePeerOnCancel() {
	<-s.ctx.Done()
	s.mu.Lock()
	peer := s.peer
	s.mu.Unlock()
	if peer != nil {
		_ = peer.Close()
	}
}

func (s *webrtcSession) waitForFFmpeg(cmd *exec.Cmd, waitDone <-chan error, stderrDone <-chan string, attempt ffmpegStartAttempt, conns ...*net.UDPConn) {
	defer s.parent.removeWebRTCSession(s.key, s)
	defer s.cancel()
	for _, conn := range conns {
		if conn != nil {
			defer conn.Close()
		}
	}

	err := <-waitDone
	stderrText := <-stderrDone
	if errors.Is(s.ctx.Err(), context.Canceled) {
		return
	}
	s.parent.reportLiveSourceFailure(s.ctx, s.streamID, s.profile)
	if stderrText != "" {
		s.logger.Debug().
			Bool("hwaccel", attempt.useHWAccel).
			Str("input_preset", attempt.inputPreset).
			Str("ffmpeg_stderr", stderrText).
			Msg("webrtc ffmpeg stderr")
	}
	if err != nil {
		if stderrText != "" {
			err = fmt.Errorf("%w: %s", err, stderrText)
		}
		s.setError(err)
		s.cancel()
		return
	}
	if stderrText != "" {
		s.setError(errors.New(stderrText))
		return
	}
	s.logger.Debug().
		Bool("hwaccel", attempt.useHWAccel).
		Str("input_preset", attempt.inputPreset).
		Msg("webrtc ffmpeg exited cleanly")
}

func (s *webrtcSession) touch() {
	s.mu.Lock()
	s.lastAccessAt = time.Now()
	s.mu.Unlock()
}

func (s *webrtcSession) setError(err error) {
	if err == nil {
		return
	}
	s.mu.Lock()
	if s.lastError == nil {
		s.lastError = err
	}
	s.mu.Unlock()
	s.logger.Error().Err(err).Msg("webrtc session error")
}

func (s *webrtcSession) status(externalUplinkEnabled bool) WorkerStatus {
	s.mu.Lock()
	defer s.mu.Unlock()

	status := WorkerStatus{
		ProcessID:        s.processID,
		SharedInput:      s.profile.LiveRelayURL != "",
		Key:              s.key,
		Format:           "webrtc",
		StreamID:         s.streamID,
		Channel:          detectWorkerChannel(s.streamID, s.profile.StreamURL),
		Profile:          s.profileName,
		SourceSubtype:    s.profile.Subtype,
		SourceVideoCodec: s.profile.VideoCodec,
		SourceAudioCodec: s.profile.AudioCodec,
		SourceWidth:      s.profile.SourceWidth,
		SourceHeight:     s.profile.SourceHeight,
		Viewers:          1,
		LastAccessAt:     s.lastAccessAt,
		StartedAt:        s.startedAt,
		SourceURL:        redactURLUserinfo(s.profile.StreamURL),
		Recommended:      s.profile.Recommended,
		FrameRate:        maxInt(s.profile.FrameRate, s.parent.cfg.FrameRate),
		Threads:          s.parent.cfg.Threads,
		ScaleWidth:       s.parent.cfg.ScaleWidth,
		MaxWorkers:       s.parent.cfg.MaxWorkers,
		IdleTimeout:      s.parent.cfg.IdleTimeout.String(),
		FFmpegPath:       s.parent.cfg.FFmpegPath,
		RTSPTransport:    firstNonEmpty(s.profile.RTSPTransport, "tcp"),
		InputPreset:      s.activeAttempt.inputPreset,
		HWAccelActive:    s.activeAttempt.useHWAccel,
		AudioEnabled:     s.hasAudio,
	}
	status.OutputVideoCodec = "H.264"
	status.OutputVideoEncoder = workerH264EncoderLabel(s.parent.cfg, s.activeAttempt.useHWAccel)
	status.OutputAudioCodec = conditionalCodec(s.hasAudio, "Opus")
	status.OutputWidth, status.OutputHeight = resolvedOutputDimensions(s.profile.SourceWidth, s.profile.SourceHeight, s.parent.cfg.ScaleWidth)
	if s.lastError != nil {
		status.LastError = s.lastError.Error()
	}
	status.UplinkActive = s.uplinkActive
	status.UplinkPackets = s.uplinkPackets
	status.UplinkCodec = s.uplinkCodec
	status.ExternalUplinkEnabled = externalUplinkEnabled
	status.UplinkTargetCount = s.uplinkTargetCount
	status.UplinkForwardedPackets = s.uplinkForwardedPackets
	status.UplinkForwardErrors = s.uplinkForwardErrors
	return status
}

func drainRTCP(ctx context.Context, sender *webrtc.RTPSender) {
	if sender == nil {
		return
	}

	buffer := make([]byte, 1500)
	for {
		if ctx.Err() != nil {
			return
		}
		if _, _, err := sender.Read(buffer); err != nil {
			return
		}
	}
}

func listenLocalRTP() (*net.UDPConn, error) {
	return net.ListenUDP("udp4", &net.UDPAddr{
		IP:   net.ParseIP("127.0.0.1"),
		Port: 0,
	})
}

func udpPort(addr net.Addr) int {
	if udpAddr, ok := addr.(*net.UDPAddr); ok {
		return udpAddr.Port
	}
	return 0
}

func toPionSessionDescription(input WebRTCSessionDescription) (webrtc.SessionDescription, error) {
	typ := webrtc.NewSDPType(strings.TrimSpace(input.Type))
	if typ == webrtc.SDPTypeUnknown {
		return webrtc.SessionDescription{}, fmt.Errorf("unsupported sdp type %q", input.Type)
	}

	sdp := normalizeSDPForPion(input.SDP)
	if strings.TrimSpace(sdp) == "" {
		return webrtc.SessionDescription{}, errors.New("sdp is required")
	}

	return webrtc.SessionDescription{
		Type: typ,
		SDP:  sdp,
	}, nil
}

func normalizeSDPForPion(raw string) string {
	sdp := strings.Trim(raw, "\x00 \t")
	sdp = strings.ReplaceAll(sdp, "\r\n", "\n")
	sdp = strings.ReplaceAll(sdp, "\r", "\n")

	var normalized strings.Builder
	normalized.Grow(len(sdp) + 2)
	for line := range strings.SplitSeq(sdp, "\n") {
		line = strings.TrimRight(line, " \t")
		if line == "" {
			continue
		}
		if normalized.Len() > 0 {
			normalized.WriteString("\r\n")
		}
		normalized.WriteString(line)
	}
	if normalized.Len() == 0 {
		return ""
	}

	// Keep SDP in canonical CRLF form and explicitly terminate the final line.
	// This avoids Pion parser failures like "failed to unmarshal SDP: EOF".
	normalized.WriteString("\r\n")
	return normalized.String()
}

func toPionICEServers(input []WebRTCICEServer) []webrtc.ICEServer {
	servers := make([]webrtc.ICEServer, 0, len(input))
	for _, server := range input {
		urls := make([]string, 0, len(server.URLs))
		for _, rawURL := range server.URLs {
			if strings.TrimSpace(rawURL) != "" {
				urls = append(urls, strings.TrimSpace(rawURL))
			}
		}
		if len(urls) == 0 {
			continue
		}
		servers = append(servers, webrtc.ICEServer{
			URLs:       urls,
			Username:   strings.TrimSpace(server.Username),
			Credential: strings.TrimSpace(server.Credential),
		})
	}
	return servers
}

func newUplinkForwarders(targets []string, logger zerolog.Logger) []*uplinkForwarder {
	forwarders := make([]*uplinkForwarder, 0, len(targets))
	for _, rawTarget := range targets {
		forwarder, err := dialUplinkForwarder(rawTarget)
		if err != nil {
			logger.Warn().Err(err).Str("target", rawTarget).Msg("skip invalid webrtc uplink target")
			continue
		}
		forwarders = append(forwarders, forwarder)
	}
	return forwarders
}

func dialUplinkForwarder(rawTarget string) (*uplinkForwarder, error) {
	parsed, err := url.Parse(strings.TrimSpace(rawTarget))
	if err != nil {
		return nil, err
	}
	if parsed.Host == "" {
		return nil, fmt.Errorf("missing host")
	}

	addr, err := net.ResolveUDPAddr("udp", parsed.Host)
	if err != nil {
		return nil, err
	}
	conn, err := net.DialUDP("udp", nil, addr)
	if err != nil {
		return nil, err
	}
	return &uplinkForwarder{
		target: rawTarget,
		conn:   conn,
	}, nil
}

func closeUplinkForwarders(forwarders []*uplinkForwarder) {
	for _, forwarder := range forwarders {
		if forwarder != nil && forwarder.conn != nil {
			_ = forwarder.conn.Close()
		}
	}
}
