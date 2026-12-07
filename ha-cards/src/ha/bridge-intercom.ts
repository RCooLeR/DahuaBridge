import type { CameraStreamViewModel } from "../domain/model";
import { z } from "zod";
import { acquireIntercomMicrophone, intercomMicrophoneError, preferIntercomCodecs } from "./bridge-intercom-audio";

export type BridgeIntercomPhase =
  | "idle"
  | "negotiating"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

export interface BridgeIntercomSnapshot {
  enabled: boolean;
  phase: BridgeIntercomPhase;
  statusText: string;
  error: string;
}

interface BridgeIntercomSessionOptions {
  onChange: (snapshot: BridgeIntercomSnapshot) => void;
  fetchImpl?: typeof fetch;
  createPeerConnection?: (configuration?: RTCConfiguration) => RTCPeerConnection;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  getAudioCapabilities?: () => RTCRtpCapabilities | null;
  setTimeoutImpl?: typeof globalThis.setTimeout;
  clearTimeoutImpl?: typeof globalThis.clearTimeout;
}

const INITIAL_SNAPSHOT: BridgeIntercomSnapshot = {
  enabled: false,
  phase: "idle",
  statusText: "Mic inactive",
  error: "",
};

class IntercomConnectionError extends Error {}

function connectionErrorText(error: unknown): string {
  return error instanceof IntercomConnectionError ? error.message : "Browser microphone setup failed.";
}

export function buildWebRtcOfferUrl(baseUrl: string | null): string | null {
  const normalizedBaseUrl = baseUrl?.trim();
  if (!normalizedBaseUrl) {
    return null;
  }

  try {
    const parsed = new URL(normalizedBaseUrl, globalThis.location?.href);
    parsed.pathname = normalizeOfferPath(parsed.pathname);
    return parsed.toString();
  } catch {
    return normalizeOfferPath(normalizedBaseUrl);
  }
}

export function resolveIntercomOfferUrl(stream: Pick<CameraStreamViewModel, "localIntercomUrl" | "profiles" | "preferredVideoProfile">): string | null {
  if (stream.preferredVideoProfile) {
    const preferredProfile =
      stream.profiles.find((profile) => profile.key === stream.preferredVideoProfile) ?? null;
    if (preferredProfile?.localWebRtcUrl) {
      return buildWebRtcOfferUrl(preferredProfile.localWebRtcUrl);
    }
  }

  const recommendedProfile =
    stream.profiles.find((profile) => profile.recommended && profile.localWebRtcUrl) ??
    stream.profiles.find((profile) => profile.localWebRtcUrl) ??
    null;
  if (recommendedProfile?.localWebRtcUrl) {
    return buildWebRtcOfferUrl(recommendedProfile.localWebRtcUrl);
  }

  return buildWebRtcOfferUrl(stream.localIntercomUrl);
}

export class BridgeIntercomSessionController {
  private readonly options: BridgeIntercomSessionOptions;
  private readonly fetchImpl: typeof fetch;
  private readonly createPeerConnection: (configuration?: RTCConfiguration) => RTCPeerConnection;
  private readonly getUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStream>) | null;
  private readonly getAudioCapabilities: () => RTCRtpCapabilities | null;
  private readonly setTimeoutImpl: typeof globalThis.setTimeout;
  private readonly clearTimeoutImpl: typeof globalThis.clearTimeout;
  private reconnectTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private peer: RTCPeerConnection | null = null;
  private micStream: MediaStream | null = null;
  private reconnectAttempts = 0;
  private desiredEnabled = false;
  private currentOfferUrl: string | null = null;
  private connectionVersion = 0;
  private connectionAbort: AbortController | null = null;
  private connectionTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  private readonly microphoneEnded = () => this.fail("The microphone disconnected. Start talking again to reconnect it.");
  private snapshot: BridgeIntercomSnapshot = INITIAL_SNAPSHOT;

  constructor(options: BridgeIntercomSessionOptions) {
    this.options = options;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.createPeerConnection =
      options.createPeerConnection ??
      ((configuration) => new RTCPeerConnection(configuration));
    this.getUserMedia =
      options.getUserMedia ??
      globalThis.navigator?.mediaDevices?.getUserMedia?.bind(globalThis.navigator.mediaDevices) ??
      null;
    this.getAudioCapabilities = options.getAudioCapabilities ??
      (() => globalThis.RTCRtpSender?.getCapabilities("audio") ?? null);
    this.setTimeoutImpl = options.setTimeoutImpl ?? globalThis.setTimeout.bind(globalThis);
    this.clearTimeoutImpl = options.clearTimeoutImpl ?? globalThis.clearTimeout.bind(globalThis);
  }

  currentSnapshot(): BridgeIntercomSnapshot {
    return this.snapshot;
  }

  async enable(offerUrl: string): Promise<void> {
    const normalizedOfferUrl = buildWebRtcOfferUrl(offerUrl);
    if (!normalizedOfferUrl) {
      this.fail("Bridge intercom offer URL is unavailable for this VTO.");
      return;
    }

    this.desiredEnabled = true;
    this.currentOfferUrl = normalizedOfferUrl;
    const version = ++this.connectionVersion;

    try {
      await this.connect(version, false);
    } catch (error) {
      // An old permission/offer rejection must not close a newer microphone session.
      if (version !== this.connectionVersion || !this.desiredEnabled) return;
      this.fail(connectionErrorText(error));
    }
  }

  async disable(): Promise<void> {
    this.desiredEnabled = false;
    this.currentOfferUrl = null;
    this.connectionVersion += 1;
    this.clearReconnectTimer();
    this.closePeer();
    this.stopMicStream();
    this.reconnectAttempts = 0;
    this.publish(INITIAL_SNAPSHOT);
  }

  private async connect(version: number, isReconnect: boolean): Promise<void> {
    const offerUrl = this.currentOfferUrl;
    if (!this.desiredEnabled || !offerUrl) {
      return;
    }

    this.clearReconnectTimer();
    this.closePeer();
    const controller = new AbortController();
    this.connectionAbort = controller;
    this.publish({
      enabled: true,
      phase: isReconnect ? "reconnecting" : "negotiating",
      statusText: isReconnect ? "Reconnecting mic" : "Negotiating mic",
      error: "",
    });

    const peer = this.createPeerConnection({ iceServers: [] });
    this.peer = peer;
    peer.onconnectionstatechange = () => {
      this.handleConnectionStateChange(peer);
    };
    peer.addTransceiver("video", { direction: "recvonly" });
    // Keep preview audio separate: its codec may be Opus while the VTO talk
    // channel needs G.711 in the opposite direction.
    peer.addTransceiver("audio", { direction: "recvonly" });
    // Permission prompts cannot be closed by script, but a held prompt must not
    // leave an enabled session forever. A late grant is stopped below.
    this.connectionTimer = this.setTimeoutImpl(() => {
      if (this.isCurrentConnection(version, peer)) {
        this.fail("Microphone connection negotiation timed out.");
      }
    }, 30_000);

    if (!this.getUserMedia) {
      if (globalThis.isSecureContext === false) {
        throw new IntercomConnectionError("Microphone access requires HTTPS. Open Home Assistant through a secure address.");
      }
      throw new IntercomConnectionError("Browser microphone capture is not available in this browser.");
    }
    if (!this.micStream) {
      // Permission prompts cannot be aborted. Keep the grant local until this
      // connection still owns it, otherwise stop every newly acquired track.
      let acquired: MediaStream;
      try {
        acquired = await acquireIntercomMicrophone(this.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
          video: false,
        }), controller.signal);
      } catch (error) {
        throw new IntercomConnectionError(intercomMicrophoneError(error));
      }
      if (!this.isCurrentConnection(version, peer)) {
        for (const track of acquired.getTracks()) track.stop();
        peer.close();
        return;
      }
      this.micStream = acquired;
      for (const track of acquired.getAudioTracks()) {
        track.addEventListener?.("ended", this.microphoneEnded);
      }
    }
    if (!this.isCurrentConnection(version, peer)) {
      peer.close();
      return;
    }

    const microphone = this.micStream.getAudioTracks()[0];
    if (!microphone || microphone.readyState === "ended") {
      throw new IntercomConnectionError("No microphone is available.");
    }
    const audio = peer.addTransceiver(microphone, {
      direction: "sendonly",
      streams: [this.micStream],
    });
    const capabilities = this.getAudioCapabilities();
    if (capabilities?.codecs.length && audio.setCodecPreferences) {
      const codecs = preferIntercomCodecs(capabilities.codecs);
      if (!codecs.length) throw new IntercomConnectionError("This browser does not support the door station audio codec.");
      audio.setCodecPreferences(codecs);
    }

    this.publish({
      enabled: true,
      phase: "connecting",
      statusText: "Connecting mic",
      error: "",
    });

    const offer = await peer.createOffer();
    if (!this.isCurrentConnection(version, peer)) {
      peer.close();
      return;
    }
    await peer.setLocalDescription(offer);
    if (!this.isCurrentConnection(version, peer)) {
      peer.close();
      return;
    }
    await waitForIceComplete(peer, controller.signal);
    if (!this.isCurrentConnection(version, peer)) {
      peer.close();
      return;
    }

    const response = await this.fetchImpl(offerUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(peer.localDescription),
      signal: controller.signal,
    });
    if (!this.isCurrentConnection(version, peer)) return;
    if (!response.ok) {
      throw new IntercomConnectionError(response.status === 409
        ? "The door station talk channel is busy. Close another talk session and try again."
        : response.status === 415
        ? "This browser does not support the door station audio codec."
        : "The bridge could not start the talk channel.");
    }

    const result = intercomAnswerSchema.safeParse(await response.json());
    if (!result.success) throw new IntercomConnectionError("The bridge returned an invalid microphone connection response.");
    const answer: RTCSessionDescriptionInit = result.data;
    if (!this.isCurrentConnection(version, peer)) {
      peer.close();
      return;
    }
    await peer.setRemoteDescription(answer);
    if (!this.isCurrentConnection(version, peer)) {
      peer.close();
      return;
    }

    if (peer.connectionState !== "connected") {
      this.publish({
        enabled: true,
        phase: "connecting",
        statusText: "Waiting for bridge media",
        error: "",
      });
    }
  }

  private handleConnectionStateChange(peer: RTCPeerConnection): void {
    if (this.peer !== peer || !this.desiredEnabled) {
      return;
    }

    switch (peer.connectionState) {
      case "connected":
        this.clearReconnectTimer();
        this.clearConnectionTimer();
        this.reconnectAttempts = 0;
        this.publish({
          enabled: true,
          phase: "connected",
          statusText: "Mic connected",
          error: "",
        });
        return;
      case "new":
        this.publish({
          enabled: true,
          phase: "negotiating",
          statusText: "Negotiating mic",
          error: "",
        });
        return;
      case "connecting":
        this.publish({
          enabled: true,
          phase: "connecting",
          statusText: "Connecting mic",
          error: "",
        });
        return;
      case "disconnected":
      case "failed":
        this.scheduleReconnect(`connection ${peer.connectionState}`);
        return;
      case "closed":
        this.scheduleReconnect("connection closed");
        return;
      default:
        this.publish({
          enabled: true,
          phase: "connecting",
          statusText: `Mic ${peer.connectionState}`,
          error: "",
        });
    }
  }

  private scheduleReconnect(reason: string): void {
    if (!this.desiredEnabled || !this.currentOfferUrl || this.reconnectTimer !== null) {
      return;
    }

    this.reconnectAttempts += 1;
    const delay = reconnectDelayMilliseconds(this.reconnectAttempts);
    this.publish({
      enabled: true,
      phase: "reconnecting",
      statusText: `Reconnecting mic in ${Math.max(1, Math.round(delay / 1000))}s`,
      error: "",
    });
    this.reconnectTimer = this.setTimeoutImpl(() => {
      this.reconnectTimer = null;
      const version = ++this.connectionVersion;
      void this.connect(version, true).catch((error) => {
        if (!this.desiredEnabled || version !== this.connectionVersion) {
          return;
        }
        this.closePeer();
        this.publish({
          enabled: true,
          phase: "reconnecting",
          statusText: "Retrying mic",
          error: connectionErrorText(error),
        });
        this.scheduleReconnect(reason);
      });
    }, delay);
  }

  private isCurrentConnection(version: number, peer: RTCPeerConnection): boolean {
    return (
      this.desiredEnabled &&
      this.currentOfferUrl !== null &&
      this.connectionVersion === version &&
      this.peer === peer
    );
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer === null) {
      return;
    }
    this.clearTimeoutImpl(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private closePeer(): void {
    this.clearConnectionTimer();
    this.connectionAbort?.abort();
    this.connectionAbort = null;
    if (!this.peer) {
      return;
    }
    const peer = this.peer;
    this.peer = null;
    try {
      peer.onconnectionstatechange = null;
      peer.close();
    } catch {
      return;
    }
  }

  private stopMicStream(): void {
    if (!this.micStream) {
      return;
    }
    for (const track of this.micStream.getTracks()) {
      track.removeEventListener?.("ended", this.microphoneEnded);
      track.stop();
    }
    this.micStream = null;
  }

  private publish(snapshot: BridgeIntercomSnapshot): void {
    this.snapshot = snapshot;
    this.options.onChange(snapshot);
  }

  private clearConnectionTimer(): void {
    if (this.connectionTimer === null) return;
    this.clearTimeoutImpl(this.connectionTimer);
    this.connectionTimer = null;
  }

  private fail(error: string): void {
    this.desiredEnabled = false;
    this.currentOfferUrl = null;
    this.connectionVersion += 1;
    this.clearReconnectTimer();
    this.closePeer();
    this.stopMicStream();
    this.publish({ enabled: false, phase: "error", statusText: "Mic unavailable", error });
  }
}

const intercomAnswerSchema = z.object({
  type: z.literal("answer"),
  sdp: z.string().min(1).max(1_048_576),
});

function normalizeOfferPath(pathOrUrl: string): string {
  const trimmed = pathOrUrl.trim();
  if (!trimmed) {
    return trimmed;
  }

  const withoutOffer = trimmed.replace(/\/offer\/?$/, "");
  const intercomPathMatch = withoutOffer.match(/^(.*\/api\/v1\/media\/)(intercom|webrtc)(\/.+)$/);
  if (intercomPathMatch) {
    return `${intercomPathMatch[1]}webrtc${intercomPathMatch[3]}/offer`;
  }
  return `${withoutOffer.replace(/\/+$/, "")}/offer`;
}

function reconnectDelayMilliseconds(attempt: number): number {
  return Math.min(1000 * 2 ** Math.min(attempt, 4), 10_000);
}

async function waitForIceComplete(peer: RTCPeerConnection, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  if (peer.iceGatheringState === "complete") {
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      peer.removeEventListener("icegatheringstatechange", onChange);
      signal.removeEventListener("abort", onAbort);
      globalThis.clearTimeout(timer);
    };
    const onChange = () => {
      if (peer.iceGatheringState === "complete") {
        cleanup();
        resolve();
      }
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = globalThis.setTimeout(() => {
      cleanup();
      reject(new IntercomConnectionError("Microphone connection negotiation timed out."));
    }, 15_000);
    peer.addEventListener("icegatheringstatechange", onChange);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
