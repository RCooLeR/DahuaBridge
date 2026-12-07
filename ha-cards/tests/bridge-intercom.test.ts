import { describe, expect, it, vi } from "vitest";

import {
  BridgeIntercomSessionController,
  buildWebRtcOfferUrl,
  resolveIntercomOfferUrl,
} from "../src/ha/bridge-intercom";
import { preferIntercomCodecs } from "../src/ha/bridge-intercom-audio";

describe("bridge intercom helpers", () => {
  it("selects mono PCMA then PCMU for the microphone", () => {
    const codecs: RTCRtpCodec[] = [
      { mimeType: "audio/opus", clockRate: 48000, channels: 2 },
      { mimeType: "audio/PCMU", clockRate: 8000, channels: 1 },
      { mimeType: "audio/PCMA", clockRate: 8000, channels: 1 },
    ];
    expect(preferIntercomCodecs(codecs).map((codec) => codec.mimeType)).toEqual([
      "audio/PCMA", "audio/PCMU",
    ]);
    expect(codecs[0]?.mimeType).toBe("audio/opus");
  });

  it("builds an offer URL from the bridge intercom helper page path", () => {
    expect(
      buildWebRtcOfferUrl("https://ha.example.com/bridge/api/v1/media/intercom/front_vto/quality"),
    ).toBe("https://ha.example.com/bridge/api/v1/media/webrtc/front_vto/quality/offer");
  });

  it("keeps existing webrtc offer URLs stable", () => {
    expect(
      buildWebRtcOfferUrl("https://ha.example.com/bridge/api/v1/media/webrtc/front_vto/quality/offer"),
    ).toBe("https://ha.example.com/bridge/api/v1/media/webrtc/front_vto/quality/offer");
  });

  it("prefers a profile-level webrtc URL and falls back to the stream intercom URL", () => {
    expect(
      resolveIntercomOfferUrl({
        localIntercomUrl: "https://ha.example.com/bridge/api/v1/media/intercom/front_vto/quality",
        preferredVideoProfile: "quality",
        profiles: [
          {
            key: "quality",
            name: "Quality",
            streamUrl: null,
            localDashUrl: null,
            localMjpegUrl: null,
            localHlsUrl: null,
            localWebRtcUrl: "https://ha.example.com/bridge/api/v1/media/webrtc/front_vto/quality",
            subtype: 0,
            rtspTransport: null,
            frameRate: 15,
            resolution: "1280x720",
            recommended: true,
          },
        ],
      }),
    ).toBe("https://ha.example.com/bridge/api/v1/media/webrtc/front_vto/quality/offer");

    expect(
      resolveIntercomOfferUrl({
        localIntercomUrl: "https://ha.example.com/bridge/api/v1/media/intercom/front_vto/quality",
        preferredVideoProfile: null,
        profiles: [],
      }),
    ).toBe("https://ha.example.com/bridge/api/v1/media/webrtc/front_vto/quality/offer");
  });
});

describe("BridgeIntercomSessionController", () => {
  it("keeps sending microphone codecs separate from receiving preview audio", async () => {
    const track = microphoneTrack();
    const peer = new FakePeerConnection();
    const controller = new BridgeIntercomSessionController({
      onChange: vi.fn(),
      getUserMedia: async () => microphoneStream(track),
      createPeerConnection: () => peer as unknown as RTCPeerConnection,
      getAudioCapabilities: () => ({ codecs: [
        { mimeType: "audio/opus", clockRate: 48000, channels: 2 },
        { mimeType: "audio/PCMA", clockRate: 8000, channels: 1 },
      ], headerExtensions: [] }),
      fetchImpl: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ type: "answer", sdp: "answer" }) }),
    });
    await controller.enable("https://bridge/api/v1/media/intercom/vto/quality");
    expect(peer.transceivers.map((item) => item.direction)).toEqual(["recvonly", "recvonly", "sendonly"]);
    expect(peer.transceivers[1]?.setCodecPreferences).not.toHaveBeenCalled();
    expect(peer.transceivers[2]?.setCodecPreferences).toHaveBeenCalledWith([
      { mimeType: "audio/PCMA", clockRate: 8000, channels: 1 },
    ]);
    await controller.disable();
  });

  it("releases the microphone if signaling never finishes", async () => {
    vi.useFakeTimers();
    try {
      const track = microphoneTrack();
      const peer = new FakePeerConnection();
      const controller = new BridgeIntercomSessionController({
        onChange: vi.fn(),
        getUserMedia: async () => microphoneStream(track),
        createPeerConnection: () => peer as unknown as RTCPeerConnection,
        fetchImpl: vi.fn((_url, init) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        })),
      });
      const pending = controller.enable("https://bridge/api/v1/media/intercom/vto/quality");
      await vi.advanceTimersByTimeAsync(30_000);
      await pending;
      expect(track.stop).toHaveBeenCalledOnce();
      expect(peer.closed).toBe(true);
      expect(controller.currentSnapshot()).toMatchObject({ enabled: false, phase: "error", error: "Microphone connection negotiation timed out." });
    } finally {
      vi.useRealTimers();
    }
  });

  it("times out an unanswered permission prompt and stops its late grant", async () => {
    vi.useFakeTimers();
    try {
      let grant!: (stream: MediaStream) => void;
      const track = microphoneTrack();
      const controller = new BridgeIntercomSessionController({
        onChange: vi.fn(),
        getUserMedia: () => new Promise((resolve) => { grant = resolve; }),
        createPeerConnection: () => new FakePeerConnection() as unknown as RTCPeerConnection,
      });
      const pending = controller.enable("https://bridge/api/v1/media/intercom/vto/quality");
      await vi.advanceTimersByTimeAsync(30_000);
      await pending;
      expect(controller.currentSnapshot()).toMatchObject({ enabled: false, phase: "error" });
      grant(microphoneStream(track));
      await Promise.resolve();
      expect(track.stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases the connection when the microphone is unplugged", async () => {
    const track = microphoneTrack();
    const peer = new FakePeerConnection();
    const controller = new BridgeIntercomSessionController({
      onChange: vi.fn(),
      getUserMedia: async () => microphoneStream(track),
      createPeerConnection: () => peer as unknown as RTCPeerConnection,
      fetchImpl: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ type: "answer", sdp: "answer" }) }),
    });
    await controller.enable("https://bridge/api/v1/media/intercom/vto/quality");
    track.dispatchEvent(new Event("ended"));
    expect(peer.closed).toBe(true);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(controller.currentSnapshot()).toMatchObject({ enabled: false, phase: "error" });
  });

  it("cancels a pending retry when the existing peer recovers", async () => {
    vi.useFakeTimers();
    try {
      const track = microphoneTrack();
      const peer = new FakePeerConnection();
      const createPeerConnection = vi.fn(() => peer as unknown as RTCPeerConnection);
      const controller = new BridgeIntercomSessionController({
        onChange: vi.fn(),
        getUserMedia: async () => microphoneStream(track),
        createPeerConnection,
        fetchImpl: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ type: "answer", sdp: "answer" }) }),
      });
      await controller.enable("https://bridge/api/v1/media/intercom/vto/quality");
      peer.connectionState = "disconnected";
      peer.onconnectionstatechange?.();
      expect(controller.currentSnapshot().phase).toBe("reconnecting");
      peer.connectionState = "connected";
      peer.onconnectionstatechange?.();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(createPeerConnection).toHaveBeenCalledOnce();
      expect(peer.closed).toBe(false);
      expect(controller.currentSnapshot().phase).toBe("connected");
      await controller.disable();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { response: { ok: false, status: 409 }, message: "The door station talk channel is busy. Close another talk session and try again." },
    { response: { ok: false, status: 415 }, message: "This browser does not support the door station audio codec." },
    { response: { ok: true, json: async () => ({ type: "offer", sdp: "wrong type" }) }, message: "The bridge returned an invalid microphone connection response." },
  ])("reports a failed handshake and stops the microphone: $message", async ({ response, message }) => {
    const track = microphoneTrack();
    const controller = new BridgeIntercomSessionController({
      onChange: vi.fn(),
      getUserMedia: async () => microphoneStream(track),
      createPeerConnection: () => new FakePeerConnection() as unknown as RTCPeerConnection,
      fetchImpl: vi.fn().mockResolvedValue(response),
    });
    await controller.enable("https://bridge/api/v1/media/intercom/vto/quality");
    expect(controller.currentSnapshot()).toMatchObject({ phase: "error", error: message });
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("does not expose raw signaling errors in the card", async () => {
    const track = microphoneTrack();
    const controller = new BridgeIntercomSessionController({
      onChange: vi.fn(),
      getUserMedia: async () => microphoneStream(track),
      createPeerConnection: () => new FakePeerConnection() as unknown as RTCPeerConnection,
      fetchImpl: vi.fn().mockRejectedValue(new Error("internal transport details")),
    });
    await controller.enable("https://bridge/api/v1/media/intercom/vto/quality");
    expect(controller.currentSnapshot().error).toBe("Browser microphone setup failed.");
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("stops a microphone granted after the session was disabled", async () => {
    let grant!: (stream: MediaStream) => void;
    const track = { stop: vi.fn() };
    const peer = new FakePeerConnection();
    const controller = new BridgeIntercomSessionController({
      onChange: vi.fn(),
      getUserMedia: () => new Promise((resolve) => { grant = resolve; }),
      createPeerConnection: () => peer as unknown as RTCPeerConnection,
    });
    const pending = controller.enable("https://bridge/api/v1/media/intercom/vto/quality");
    await controller.disable();
    grant({ getTracks: () => [track] } as unknown as MediaStream);
    await pending;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(controller.currentSnapshot()).toMatchObject({ enabled: false, phase: "idle" });
  });

  it("does not let an obsolete microphone rejection close a newer session", async () => {
    let rejectOld!: (error: Error) => void;
    const track = { stop: vi.fn() };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
    const peers: FakePeerConnection[] = [];
    const controller = new BridgeIntercomSessionController({
      onChange: vi.fn(),
      getUserMedia: vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectOld = reject; })).mockResolvedValue(stream),
      fetchImpl: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ type: "answer", sdp: "answer" }) }),
      createPeerConnection: () => {
        const peer = new FakePeerConnection();
        peers.push(peer);
        return peer as unknown as RTCPeerConnection;
      },
    });
    const old = controller.enable("https://bridge/api/v1/media/intercom/old/quality");
    await controller.enable("https://bridge/api/v1/media/intercom/new/quality");
    rejectOld(new Error("Permission dismissed"));
    await old;
    expect(peers[1]?.closed).toBe(false);
    expect(track.stop).not.toHaveBeenCalled();
    expect(controller.currentSnapshot()).toMatchObject({ enabled: true, phase: "connected" });
    await controller.disable();
  });

  it("cancels ICE negotiation when disabled without leaving a pending enable", async () => {
    const track = { stop: vi.fn() };
    const peer = new FakePeerConnection();
    peer.iceGatheringState = "gathering";
    const controller = new BridgeIntercomSessionController({
      onChange: vi.fn(),
      getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) as unknown as MediaStream,
      createPeerConnection: () => peer as unknown as RTCPeerConnection,
    });
    const pending = controller.enable("https://bridge/api/v1/media/intercom/vto/quality");
    await vi.waitFor(() => expect(peer.localDescription).not.toBeNull());
    await controller.disable();
    await pending;
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("enables and disables the browser microphone session", async () => {
    const snapshots: string[] = [];
    const micTrack = { stop: vi.fn() };
    const micStream = {
      getAudioTracks: () => [micTrack],
      getTracks: () => [micTrack],
    } as unknown as MediaStream;
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ type: "answer", sdp: "answer" }),
    }) as Response);
    const getUserMedia = vi.fn(async () => micStream);
    const peer = new FakePeerConnection();
    const controller = new BridgeIntercomSessionController({
      onChange: (snapshot) => {
        snapshots.push(`${snapshot.phase}:${snapshot.statusText}`);
      },
      fetchImpl,
      getUserMedia,
      createPeerConnection: () => peer as unknown as RTCPeerConnection,
    });

    await controller.enable("https://ha.example.com/bridge/api/v1/media/intercom/front_vto/quality");

    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      video: false,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://ha.example.com/bridge/api/v1/media/webrtc/front_vto/quality/offer",
      expect.objectContaining({
        method: "POST",
      }),
    );
    expect(controller.currentSnapshot()).toMatchObject({
      enabled: true,
      phase: "connected",
      statusText: "Mic connected",
      error: "",
    });

    await controller.disable();

    expect(micTrack.stop).toHaveBeenCalledTimes(1);
    expect(peer.closed).toBe(true);
    expect(controller.currentSnapshot()).toMatchObject({
      enabled: false,
      phase: "idle",
      statusText: "Mic inactive",
      error: "",
    });
    expect(snapshots).toContain("connected:Mic connected");
  });
});

class FakePeerConnection {
  connectionState: RTCPeerConnectionState = "new";
  iceGatheringState: RTCIceGatheringState = "complete";
  localDescription: RTCSessionDescriptionInit | null = null;
  onconnectionstatechange: (() => void) | null = null;
  closed = false;
  transceivers: Array<{ direction: RTCRtpTransceiverDirection; setCodecPreferences: ReturnType<typeof vi.fn> }> = [];

  addTransceiver(_kind: string | MediaStreamTrack, options: RTCRtpTransceiverInit) {
    const transceiver = { direction: options.direction ?? "sendrecv", setCodecPreferences: vi.fn() };
    this.transceivers.push(transceiver);
    return transceiver;
  }

  addTrack(): void {}

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: "offer", sdp: "offer" };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description;
  }

  async setRemoteDescription(): Promise<void> {
    this.connectionState = "connected";
    this.onconnectionstatechange?.();
  }

  addEventListener(): void {}

  removeEventListener(): void {}

  close(): void {
    this.closed = true;
    this.connectionState = "closed";
  }
}

function microphoneTrack() {
  return Object.assign(new EventTarget(), { stop: vi.fn(), readyState: "live" });
}

function microphoneStream(track: ReturnType<typeof microphoneTrack>): MediaStream {
  return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
}
