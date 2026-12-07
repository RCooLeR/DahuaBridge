# VTO browser talk

The surveillance card and bridge intercom page send the browser microphone over
WebRTC to the bridge. The bridge opens a separate ONVIF RTSP backchannel directly
to the VTO and sends audio to its speaker. Normal live viewing uses the shared
RTSP relay and does not reserve the talk channel. One microphone session owns a
VTO at a time; stop the other session before retrying a busy channel.

## Setup

Use HTTPS or localhost for browser microphone access. Grant microphone permission
to the browser or Home Assistant app. The browser sends mono G.711 audio; camera
audio received by the browser keeps its own codec. The bridge prefers PCMA, then
PCMU, and can convert G.711 input to an advertised L16 backchannel. It uses RTSP
over TCP, the advertised control path and payload type, and closes the device
session when the microphone session ends.

Some firmware uses a separate ONVIF account for talk. Set `onvif_username` and
`onvif_password` in the VTO's existing device configuration when required. Empty
values fall back to the primary device credentials. These values and the native
talk URL stay inside the bridge.

HTTP CGI authentication supports MD5/SHA-256 Digest, session variants, fresh
single-use nonces and firmware that offers multiple algorithms but accepts only
one. A device's HTTP redirect to HTTPS is followed only on the same hostname
with the identical command URI. HTTPS still validates its certificate unless
`insecure_skip_tls` was explicitly enabled for that device.

Some VTOs advertise PCM/L16 yet remain silent on that format. Set the main audio
encoder to G.711A at 8000 Hz on the VTO, or explicitly enable the workaround:

```yaml
allow_config_writes: true
talkback_force_g711: true
```

With this policy, every microphone connection reads the current `Encode` config,
sets only the main stream's compression and frequency if needed, and reads them
back before opening talk. Firmware reverting between calls is corrected on the
next talk. It leaves the setting in place; other viewers such as DMSS may notice
the codec change. The default is off. Without it, talk needs no CGI request and
can work on devices where HTTP login is unavailable.

## Troubleshooting

The bridge intercom page has **Play Test Tone (3 s)**. It sends a fixed 600 Hz
tone through the same backchannel, without a browser microphone. Listen at the
door to verify output. The authenticated
`POST /api/v1/vto/{deviceID}/intercom/test-tone` endpoint performs the same test and
refuses to interrupt an existing talk session. A successful response confirms
the packets were sent, not that the physical speaker was audible.

- **Busy:** close DMSS and any other client holding a talk backchannel. Configure
  third-party previews to disable backchannel acquisition (for go2rtc sources,
  `#backchannel=0`). DahuaBridge previews do not request it.
- **Connected but silent:** verify the VTO advertises PCMA/8000 and use the
  G.711A workaround if needed. WebRTC connected and increasing forwarded-packet
  counters confirm transport, not acoustic output at the speaker.
- **Unsupported codec:** the talk SDP or browser does not offer supported audio.
  The API returns `intercom_codec_unsupported`; it does not silently accept Opus
  and send it to a G.711 speaker.
- **Unavailable:** check the RTSP/ONVIF account, reachability and device talk
  support. Device details and credentials are excluded from the API error.
- **No browser microphone:** check HTTPS and OS/app microphone permission.

The existing external UDP RTP exporter remains available. Its enable/disable
controls apply only to that exporter. Browser microphone codec negotiation also
determines exported RTP; the native VTO path uses G.711 rather than Opus.

## Compatibility reference

The transport and compatibility work was informed by
[RystV121/dahua-vto-talk](https://github.com/RystV121/dahua-vto-talk/tree/4280317ddfd56d8bbf58a5195963c8189726b80d)
(MIT). Its tests cover a VTO emulator, go2rtc comparisons, HA and browser flows;
its hardware reports are model/firmware specific. DahuaBridge implements the
protocol in Go using its existing RTSP and WebRTC libraries, with synthetic
regression tests. Verify audibility and talk-channel release on your own VTO.

The existing call state, last-ring sensors, answer/hangup/lock controls and
surveillance cards remain the Home Assistant interface. Upstream's separate
notifications, TTS quick replies, courier auto-answer, popup and picture-history
subsystem are not included in this transport implementation. In particular,
talking does not answer a call or unlock a door automatically.
