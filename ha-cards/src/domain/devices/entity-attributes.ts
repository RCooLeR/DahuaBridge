import type { HassEntity } from "../../types/home-assistant";
import { normalizeArchiveSearchUrlTemplate } from "../archive";

import type {
  BridgeFeatureSummary,
  BridgeCaptureSummary,
  BridgeControlsSummary,
  BridgeIntercomSummary,
  BridgeStreamProfileModel,
  BridgeLiveSourceModel,
  LiveSourceSelection,
} from "./device-types";
import {
  isObject,
  stringValue,
  stringArray,
  numberArray,
  numberValue,
  booleanValue,
  booleanOrNull,
  booleanAttribute,
} from "./values";

// Readers for the bridge_* attributes the integration puts on camera entities.

export function liveSourceSelection(liveSource: BridgeLiveSourceModel | undefined): LiveSourceSelection {
  if (liveSource?.overrideSource !== undefined) {
    return liveSource.overrideSource || "default";
  }
  return liveSource?.source ?? "nvr";
}

export interface BridgeFeatureShape {
  key?: unknown;
  label?: unknown;
  group?: unknown;
  kind?: unknown;
  url?: unknown;
  supported?: unknown;
  parameter_key?: unknown;
  parameter_value?: unknown;
  commands?: unknown;
  actions?: unknown;
  targets?: unknown;
  allowed_values?: unknown;
  min_value?: unknown;
  max_value?: unknown;
  step_value?: unknown;
  current_value?: unknown;
  active?: unknown;
  current_text?: unknown;
}

export interface BridgeControlsShape {
  ptz?: {
    url?: unknown;
    supported?: unknown;
    pan?: unknown;
    tilt?: unknown;
    zoom?: unknown;
    focus?: unknown;
    move_relatively?: unknown;
    auto_scan?: unknown;
    preset?: unknown;
    pattern?: unknown;
    tour?: unknown;
    commands?: unknown;
  };
  aux?: {
    url?: unknown;
    supported?: unknown;
    outputs?: unknown;
    features?: unknown;
  };
  audio?: {
    supported?: unknown;
    playback_supported?: unknown;
    playback_siren?: unknown;
    playback_quick_reply?: unknown;
    playback_formats?: unknown;
    playback_file_count?: unknown;
  };
  recording?: {
    url?: unknown;
    supported?: unknown;
    active?: unknown;
    mode?: unknown;
  };
  validation_notes?: unknown;
}

export interface BridgeCaptureShape {
  snapshot_url?: unknown;
  active?: unknown;
  start_recording_url?: unknown;
  stop_recording_url?: unknown;
  recordings_url?: unknown;
  active_clip_id?: unknown;
  active_clip_download_url?: unknown;
}

export interface BridgeArchiveAttributeSummary {
  smdIvsUrl: string | null;
  chunksUrl: string | null;
}

export interface BridgeIntercomShape {
  [key: string]: unknown;
}

export interface BridgeProfileShape {
  name?: unknown;
  stream_url?: unknown;
  recorder_stream_url?: unknown;
  local_mjpeg_url?: unknown;
  local_hls_url?: unknown;
  local_dash_url?: unknown;
  local_webrtc_url?: unknown;
  subtype?: unknown;
  rtsp_transport?: unknown;
  frame_rate?: unknown;
  source_width?: unknown;
  source_height?: unknown;
  use_wallclock_as_timestamps?: unknown;
  recommended?: unknown;
}

export function bridgeFeaturesForEntity(entity: HassEntity | undefined): BridgeFeatureSummary[] {
  const value = entity?.attributes.bridge_features;
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .filter(isObject)
    .map((feature) => {
      const typed = feature as BridgeFeatureShape;
      return {
        key: stringValue(typed.key),
        label: stringValue(typed.label),
        group: stringValue(typed.group),
        kind: stringValue(typed.kind),
        url: stringValue(typed.url),
        supported: booleanValue(typed.supported),
        parameterKey: stringValue(typed.parameter_key),
        parameterValue: stringValue(typed.parameter_value),
        commands: stringArray(typed.commands),
        actions: stringArray(typed.actions),
        targets: Array.isArray(typed.targets)
          ? typed.targets.filter(isObject).map((target) => ({
              key: stringValue(target.key),
              label: stringValue(target.label),
              url: stringValue(target.url),
            }))
          : [],
        allowedValues: numberArray(typed.allowed_values),
        minValue: numberValue(typed.min_value),
        maxValue: numberValue(typed.max_value),
        stepValue: numberValue(typed.step_value),
        currentValue: numberValue(typed.current_value),
        active: booleanOrNull(typed.active),
        currentText: stringValue(typed.current_text),
      };
    });
}

export function bridgeArchiveAttributesForEntity(
  entity: HassEntity | undefined,
): BridgeArchiveAttributeSummary {
  return {
    smdIvsUrl: normalizeArchiveSearchUrlTemplate(
      stringValue(entity?.attributes.bridge_archive_smd_ivs_url_template),
    ),
    chunksUrl: normalizeArchiveSearchUrlTemplate(
      stringValue(entity?.attributes.bridge_archive_recording_chunks_url_template) ??
        stringValue(entity?.attributes.bridge_archive_recordings_url_template),
    ),
  };
}

export function withArchiveFallbackFeatures(
  features: BridgeFeatureSummary[],
  archiveAttributes: BridgeArchiveAttributeSummary,
): BridgeFeatureSummary[] {
  const merged = [...features];

  if (
    archiveAttributes.smdIvsUrl &&
    !merged.some((feature) => feature.key === "archive_smd_ivs" && feature.url)
  ) {
    merged.push({
      key: "archive_smd_ivs",
      label: "SMD/IVS Events",
      group: "archive",
      kind: "query",
      url: archiveAttributes.smdIvsUrl,
      supported: true,
      parameterKey: null,
      parameterValue: null,
      commands: [],
      actions: [],
      targets: [],
      allowedValues: [],
      minValue: null,
      maxValue: null,
      stepValue: null,
      currentValue: null,
      active: null,
      currentText: null,
    });
  }

  if (
    archiveAttributes.chunksUrl &&
    !merged.some((feature) => feature.key === "archive_recording_chunks" && feature.url)
  ) {
    merged.push({
      key: "archive_recording_chunks",
      label: "Recording Chunks",
      group: "archive",
      kind: "query",
      url: archiveAttributes.chunksUrl,
      supported: true,
      parameterKey: null,
      parameterValue: null,
      commands: [],
      actions: [],
      targets: [],
      allowedValues: [],
      minValue: null,
      maxValue: null,
      stepValue: null,
      currentValue: null,
      active: null,
      currentText: null,
    });
  }

  return merged;
}

export function bridgeProfilesForEntity(
  entity: HassEntity | undefined,
): Record<string, BridgeStreamProfileModel> {
  const value = entity?.attributes.bridge_profiles;
  if (!isObject(value)) {
    return {};
  }

  const profiles: Record<string, BridgeStreamProfileModel> = {};
  for (const [profileKey, rawProfile] of Object.entries(value)) {
    if (!isObject(rawProfile)) {
      continue;
    }

    const typed = rawProfile as BridgeProfileShape;
    const normalizedKey = profileKey.trim();
    if (!normalizedKey) {
      continue;
    }

    profiles[normalizedKey] = {
      name: stringValue(typed.name) ?? normalizedKey,
      streamUrl: stringValue(typed.stream_url),
      recorderStreamUrl: stringValue(typed.recorder_stream_url),
      localMjpegUrl: stringValue(typed.local_mjpeg_url),
      localHlsUrl: stringValue(typed.local_hls_url),
      localDashUrl: stringValue(typed.local_dash_url),
      localWebRtcUrl: stringValue(typed.local_webrtc_url),
      subtype: numberValue(typed.subtype),
      rtspTransport: stringValue(typed.rtsp_transport),
      frameRate: numberValue(typed.frame_rate),
      sourceWidth: numberValue(typed.source_width),
      sourceHeight: numberValue(typed.source_height),
      useWallclockAsTimestamps: booleanValue(typed.use_wallclock_as_timestamps),
      recommended: booleanValue(typed.recommended),
    };
  }

  return profiles;
}

export function bridgeLiveSourceForEntity(entity: HassEntity | undefined): BridgeLiveSourceModel {
  const value = entity?.attributes.bridge_live_source;
  const source = isObject(value) ? value : {};
  return {
    source: source.source === "camera" ? "camera" : "nvr",
    preferredSource: source.preferred_source === "camera" ? "camera" : source.preferred_source === "nvr" ? "nvr" : undefined,
    fallbackReason: stringValue(source.fallback_reason),
    ...(Object.hasOwn(source, "override_source") ? {
      defaultSource: source.default_source === "camera" ? "camera" as const : "nvr" as const,
      overrideSource: source.override_source === "camera" ? "camera" as const
        : source.override_source === "nvr" ? "nvr" as const : "" as const,
    } : {}),
    cameraAvailable: source.camera_available === true,
    cameraUnavailableReason: stringValue(source.camera_unavailable_reason),
    url: stringValue(source.url),
  };
}

export function bridgeCaptureForEntity(
  entity: HassEntity | undefined,
): BridgeCaptureSummary | null {
  const captureValue = entity?.attributes.bridge_capture;
  const typed = isObject(captureValue) ? (captureValue as BridgeCaptureShape) : null;

  const snapshotUrl =
    stringValue(typed?.snapshot_url) ??
    stringValue(entity?.attributes.bridge_capture_snapshot_url) ??
    null;
  const startRecordingUrl =
    stringValue(entity?.attributes.bridge_start_recording_url) ??
    stringValue(typed?.start_recording_url) ??
    null;
  const stopRecordingUrl =
    stringValue(entity?.attributes.bridge_stop_recording_url) ??
    stringValue(typed?.stop_recording_url) ??
    null;
  const recordingsUrl =
    stringValue(entity?.attributes.bridge_recordings_url) ??
    stringValue(typed?.recordings_url) ??
    null;
  const recordingActive =
    booleanAttribute(entity?.attributes.bridge_recording_active) ||
    typed?.active === true;
  const activeClipId = stringValue(typed?.active_clip_id);
  const activeClipDownloadUrl = stringValue(typed?.active_clip_download_url);

  if (
    !snapshotUrl &&
    !startRecordingUrl &&
    !stopRecordingUrl &&
    !recordingsUrl &&
    !recordingActive &&
    !activeClipId &&
    !activeClipDownloadUrl
  ) {
    return null;
  }

  return {
    snapshotUrl,
    recordingActive,
    startRecordingUrl,
    stopRecordingUrl,
    recordingsUrl,
    activeClipId,
    activeClipDownloadUrl,
  };
}

export function bridgeControlsForEntity(
  entity: HassEntity | undefined,
): BridgeControlsSummary | null {
  const value = entity?.attributes.bridge_controls;
  if (!isObject(value)) {
    return null;
  }

  const typed = value as BridgeControlsShape;
  return {
    ptz: isObject(typed.ptz)
      ? {
          url: stringValue(typed.ptz.url),
          supported: booleanValue(typed.ptz.supported),
          pan: booleanValue(typed.ptz.pan),
          tilt: booleanValue(typed.ptz.tilt),
          zoom: booleanValue(typed.ptz.zoom),
          focus: booleanValue(typed.ptz.focus),
          moveRelatively: booleanValue(typed.ptz.move_relatively),
          autoScan: booleanValue(typed.ptz.auto_scan),
          preset: booleanValue(typed.ptz.preset),
          pattern: booleanValue(typed.ptz.pattern),
          tour: booleanValue(typed.ptz.tour),
          commands: stringArray(typed.ptz.commands),
        }
      : null,
    aux: isObject(typed.aux)
      ? {
          url: stringValue(typed.aux.url),
          supported: booleanValue(typed.aux.supported),
          outputs: stringArray(typed.aux.outputs),
          features: stringArray(typed.aux.features),
        }
      : null,
    audio: isObject(typed.audio)
      ? {
          supported: booleanValue(typed.audio.supported),
          playbackSupported: booleanValue(typed.audio.playback_supported),
          playbackSiren: booleanValue(typed.audio.playback_siren),
          playbackQuickReply: booleanValue(typed.audio.playback_quick_reply),
          playbackFormats: stringArray(typed.audio.playback_formats),
          playbackFileCount: numberValue(typed.audio.playback_file_count),
        }
      : null,
    recording: isObject(typed.recording)
      ? {
          url: stringValue(typed.recording.url),
          supported: booleanValue(typed.recording.supported),
          active: booleanValue(typed.recording.active),
          mode: stringValue(typed.recording.mode),
        }
      : null,
    validationNotes: stringArray(typed.validation_notes),
  };
}

export function bridgeIntercomForEntity(
  entity: HassEntity | undefined,
): BridgeIntercomSummary | null {
  const value = entity?.attributes.bridge_intercom;
  if (!isObject(value)) {
    return null;
  }

  const typed = value as BridgeIntercomShape;
  return {
    callState: stringValue(typed.call_state),
    lastRingAt: stringValue(typed.last_ring_at),
    lastCallStartedAt: stringValue(typed.last_call_started_at),
    lastCallEndedAt: stringValue(typed.last_call_ended_at),
    lastCallSource: stringValue(typed.last_call_source),
    lastCallDurationSeconds: numberValue(typed.last_call_duration_seconds),
    answerUrl: stringValue(typed.answer_url),
    hangupUrl: stringValue(typed.hangup_url),
    bridgeSessionResetUrl: stringValue(typed.bridge_session_reset_url),
    lockUrls: stringArray(typed.lock_urls),
    externalUplinkEnableUrl: stringValue(typed.external_uplink_enable_url),
    externalUplinkDisableUrl: stringValue(typed.external_uplink_disable_url),
    recordingUrl: stringValue(typed.recording_url),
    bridgeSessionActive: booleanValue(typed.bridge_session_active),
    bridgeSessionCount: numberValue(typed.bridge_session_count),
    externalUplinkEnabled: booleanValue(typed.external_uplink_enabled),
    bridgeUplinkActive: booleanValue(typed.bridge_uplink_active),
    bridgeUplinkCodec: stringValue(typed.bridge_uplink_codec),
    bridgeUplinkPackets: numberValue(typed.bridge_uplink_packets),
    bridgeForwardedPackets: numberValue(typed.bridge_forwarded_packets),
    bridgeForwardErrors: numberValue(typed.bridge_forward_errors),
    supportsHangup: booleanValue(typed.supports_hangup),
    supportsBridgeSessionReset: booleanValue(typed.supports_bridge_session_reset),
    supportsUnlock: booleanValue(typed.supports_unlock),
    supportsBrowserMicrophone: booleanValue(typed.supports_browser_microphone),
    supportsBridgeAudioUplink: booleanValue(typed.supports_bridge_audio_uplink),
    supportsBridgeAudioOutput: booleanValue(typed.supports_bridge_audio_output),
    supportsExternalAudioExport: booleanValue(typed.supports_external_audio_export),
    configuredExternalUplinkTargetCount: numberValue(
      typed.configured_external_uplink_target_count,
    ),
    supportsVtoCallAnswer: booleanValue(typed.supports_vto_call_answer),
    supportsVtoRecordingControl: booleanValue(typed.supports_vto_recording_control),
    supportsVtoTalkback: booleanValue(typed.supports_vto_talkback),
    supportsFullCallAcceptance: booleanValue(typed.supports_full_call_acceptance),
    autoRecordEnabled: booleanValue(typed.auto_record_enabled),
    autoRecordTimeSeconds: numberValue(typed.auto_record_time_seconds),
    validationNotes: stringArray(typed.validation_notes),
  };
}
