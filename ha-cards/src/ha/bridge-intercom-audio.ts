// Browser audio choices for the VTO talk channel, independent of preview codecs.

/** Select G.711 for the microphone; preview audio uses another transceiver. */
export function preferIntercomCodecs(codecs: RTCRtpCodec[]): RTCRtpCodec[] {
  const rank = (codec: RTCRtpCodec): number => {
    if (codec.clockRate === 8000 && (codec.channels ?? 1) === 1) {
      if (codec.mimeType.toLowerCase() === "audio/pcma") return 0;
      if (codec.mimeType.toLowerCase() === "audio/pcmu") return 1;
    }
    return 2;
  };
  const supported = codecs.filter((codec) => rank(codec) < 2);
  return supported.sort((left, right) => rank(left) - rank(right));
}

/** Release a late permission grant after cancellation or a connection timeout. */
export function acquireIntercomMicrophone(
  pending: Promise<MediaStream>,
  signal: AbortSignal,
): Promise<MediaStream> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    pending.then((stream) => {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      resolve(stream);
    }, (error: unknown) => {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
  });
}

/** Keep browser-specific microphone errors out of the localized card UI. */
export function intercomMicrophoneError(error: unknown): string {
  if (error instanceof Error) {
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Microphone access was denied. Allow microphone access for Home Assistant.";
      case "NotFoundError":
        return "No microphone is available.";
      case "NotReadableError":
        return "The microphone is busy or cannot be read.";
    }
  }
  return "Browser microphone setup failed.";
}
