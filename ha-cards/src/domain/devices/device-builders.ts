import {
  buttonEntityId,
  normalizeBridgeOrigin,
  parseChannelNumber,
  switchEntityId,
} from "../../ha/entity-id";
import {
  deviceNameForEntity,
  rootDeviceName,
  type RegistrySnapshot,
} from "../../ha/registry";
import {
  entityBooleanState,
  entityById,
} from "../../ha/state";
import type { HomeAssistant } from "../../types/home-assistant";

import type {
  VtoCallState,
  BridgeIntercomSummary,
  BridgeDetectionState,
  BridgeDeviceMetadataModel,
  BridgeDeviceDiagnosticsModel,
  BridgeCameraDeviceBase,
  NvrChannelModel,
  IpcModel,
  NvrDriveModel,
  NvrModel,
  VtoLockModel,
  VtoAlarmModel,
  VtoSubDeviceModel,
  VtoModel,
} from "./device-types";
import {
  bridgeFeaturesForEntity,
  bridgeArchiveAttributesForEntity,
  bridgeProfilesForEntity,
  bridgeLiveSourceForEntity,
  bridgeCaptureForEntity,
  bridgeControlsForEntity,
  bridgeIntercomForEntity,
} from "./entity-attributes";
import {
  type BridgeDescriptor,
  bridgeBaseUrlForEntity,
  bridgeEventsUrlForEntity,
  bridgeChannelForEntity,
  escapeRegExp,
  parseSuffixNumber,
} from "./entity-identity";
import {
  buildCameraCapabilities,
  buildVtoCapabilities,
  buildNvrRoomGroups,
  inferChildLabel,
} from "./topology";
import {
  discoverChildDeviceIds,
  childRegistryDeviceIds,
  buildRegistryDriveModel,
  buildRegistryVtoSubDeviceModel,
} from "./registry-devices";
import {
  sum,
  average,
  preferredString,
  preferredRoomLabel,
  stringValue,
  booleanAttribute,
  resolveEntityId,
  sensorStateForDevice,
  sensorNumberStateForDevice,
  binaryStateForDevice,
  optionalBinaryStateForDevice,
} from "./values";

// Builds NVR, channel, IPC, VTO, drive, lock and alarm models for one bridge device.

export function buildNvrChannelModel(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  descriptor: BridgeDescriptor,
): NvrChannelModel {
  const base = buildCameraDeviceBase(hass, registrySnapshot, descriptor);
  return {
    ...base,
    kind: "nvr_channel",
    channelNumber: bridgeChannelForEntity(base.cameraEntity) ?? parseChannelNumber(base.deviceId),
    detections: buildDetectionState(hass, registrySnapshot, base.deviceId),
  };
}

export function buildIpcModel(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  descriptor: BridgeDescriptor,
): IpcModel {
  const base = buildCameraDeviceBase(hass, registrySnapshot, descriptor);
  return {
    ...base,
    kind: "ipc",
    detections: buildDetectionState(hass, registrySnapshot, base.deviceId),
  };
}

export function buildVtoModel(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  descriptor: BridgeDescriptor,
): VtoModel {
  const base = buildCameraDeviceBase(hass, registrySnapshot, descriptor);
  const intercom = bridgeIntercomForEntity(base.cameraEntity);
  const vtoCapabilities = buildVtoCapabilities(intercom);
  const callStateRaw =
    sensorStateForDevice(hass, registrySnapshot, base.deviceId, "call_state")?.toLowerCase() ?? "";
  const doorbell = binaryStateForDevice(hass, registrySnapshot, base.deviceId, "doorbell");
  const callActive = binaryStateForDevice(hass, registrySnapshot, base.deviceId, "call");
  const online = base.online;

  let callState: VtoCallState = "idle";
  if (!online) {
    callState = "offline";
  } else if (callActive || callStateRaw.includes("talk")) {
    callState = "active";
  } else if (doorbell || callStateRaw.includes("ring")) {
    callState = "ringing";
  }

  const answerButtonEntityId =
    resolveEntityId(hass, registrySnapshot, "button", base.deviceId, "answer_call") ??
    buttonEntityId(base.deviceId, "answer_call");
  const hangupButtonEntityId =
    resolveEntityId(hass, registrySnapshot, "button", base.deviceId, "hangup_call") ??
    buttonEntityId(base.deviceId, "hangup_call");
  const autoRecordEntityId =
    resolveEntityId(hass, registrySnapshot, "switch", base.deviceId, "auto_record_enabled") ??
    switchEntityId(base.deviceId, "auto_record_enabled");
  const subDevices = discoverVtoSubDevices(hass, registrySnapshot, descriptor, base, intercom);
  const locks = subDevices.filter((device): device is VtoLockModel => device.kind === "vto_lock");
  const alarms = subDevices.filter((device): device is VtoAlarmModel => device.kind === "vto_alarm");

  return {
    ...base,
    kind: "vto",
    doorbell,
    callActive,
    accessActive: binaryStateForDevice(hass, registrySnapshot, base.deviceId, "access"),
    tamper: binaryStateForDevice(hass, registrySnapshot, base.deviceId, "tamper"),
    callState,
    callStateText:
      callState === "active"
        ? "Active Call"
        : callState === "ringing"
          ? "Ringing"
          : callState === "offline"
            ? "Offline"
            : "Idle",
    lastCallSource:
      sensorStateForDevice(hass, registrySnapshot, base.deviceId, "last_call_source") ??
      "Front Door Station",
    lastCallStartedAt:
      sensorStateForDevice(hass, registrySnapshot, base.deviceId, "last_call_started_at") ?? "",
    lastCallEndedAt:
      sensorStateForDevice(hass, registrySnapshot, base.deviceId, "last_call_ended_at") ?? "",
    lastCallDurationSeconds: sensorNumberStateForDevice(
      hass,
      registrySnapshot,
      base.deviceId,
      "last_call_duration_seconds",
    ),
    autoRecordEnabled: entityBooleanState(hass, autoRecordEntityId),
    intercom,
    answerButtonEntityId,
    hasAnswerButtonEntity: entityById(hass, answerButtonEntityId) !== undefined,
    hangupButtonEntityId,
    hasHangupButtonEntity: entityById(hass, hangupButtonEntityId) !== undefined,
    autoRecordEntityId,
    hasAutoRecordEntity: entityById(hass, autoRecordEntityId) !== undefined,
    lockCount: intercom?.lockUrls.length ?? 0,
    vtoCapabilities,
    locks,
    alarms,
    subDevices,
  };
}

export function buildNvrModel(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
    deviceId: string,
    channels: NvrChannelModel[],
): NvrModel {
  const nvrChannels = channels.filter((channel) => channel.rootDeviceId === deviceId);
  const haDeviceId = preferredString(nvrChannels.map((channel) => channel.haParentDeviceId));
  const roomLabel = preferredRoomLabel(nvrChannels.map((channel) => channel.roomLabel), "Recorder");
  const label =
    rootDeviceName(registrySnapshot, nvrChannels[0]?.cameraEntityId ?? "") ??
    deviceNameForEntity(registrySnapshot, nvrChannels[0]?.cameraEntityId ?? "") ??
    deviceId;
  const drives = discoverNvrDrives(hass, registrySnapshot, deviceId, haDeviceId, roomLabel);
  const roomGroups = buildNvrRoomGroups(deviceId, nvrChannels);
  const storageUsedPercent =
    sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "used_percent") ??
    average(drives.map((drive) => drive.usedPercent));
  const totalBytes =
    sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "total_bytes") ??
    sum(drives.map((drive) => drive.totalBytes));
  const online =
    binaryStateForDevice(hass, registrySnapshot, deviceId, "online") ||
    nvrChannels.some((channel) => channel.online);

  return {
    kind: "nvr",
    deviceId,
    rootDeviceId: deviceId,
    haDeviceId,
    haParentDeviceId: null,
    label,
    roomLabel,
    online,
    bridgeBaseUrl: nvrChannels[0]?.bridgeBaseUrl ?? null,
    eventsUrl: nvrChannels[0]?.eventsUrl ?? null,
    metadata: buildDeviceMetadata(hass, registrySnapshot, deviceId),
    diagnostics: buildDeviceDiagnostics(hass, registrySnapshot, deviceId),
    channels: nvrChannels,
    childChannels: nvrChannels,
    roomGroups,
    drives,
    childDrives: drives,
    storageUsedPercent,
    totalBytes,
    healthy:
      !binaryStateForDevice(hass, registrySnapshot, deviceId, "disk_fault") &&
      drives.every((drive) => drive.healthy),
    recordingActive: nvrChannels.some(
      (channel) => channel.controls?.recording?.active === true,
    ),
  };
}

export function buildCameraDeviceBase(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  descriptor: BridgeDescriptor,
): BridgeCameraDeviceBase {
  const cameraEntity = entityById(hass, descriptor.cameraEntityId);
  const controls = bridgeControlsForEntity(cameraEntity);
  const features = bridgeFeaturesForEntity(cameraEntity);
  const archiveAttributes = bridgeArchiveAttributesForEntity(cameraEntity);
  const capture = bridgeCaptureForEntity(cameraEntity);
  const liveSource = bridgeLiveSourceForEntity(cameraEntity);
  const streamSource =
    stringValue(cameraEntity?.attributes.stream_source) ??
    stringValue(cameraEntity?.attributes.snapshot_url);

  return {
    kind: descriptor.kind,
    deviceId: descriptor.deviceId,
    rootDeviceId: descriptor.rootDeviceId,
    haDeviceId: descriptor.haDeviceId,
    haParentDeviceId: descriptor.haParentDeviceId,
    label: descriptor.label,
    roomLabel: descriptor.roomLabel,
    cameraEntityId: descriptor.cameraEntityId,
    cameraEntity,
    online: binaryStateForDevice(hass, registrySnapshot, descriptor.deviceId, "online"),
    bridgeBaseUrl: bridgeBaseUrlForEntity(cameraEntity) ?? normalizeBridgeOrigin(streamSource),
    eventsUrl: bridgeEventsUrlForEntity(cameraEntity),
    metadata: buildDeviceMetadata(hass, registrySnapshot, descriptor.deviceId),
    diagnostics: buildDeviceDiagnostics(hass, registrySnapshot, descriptor.deviceId),
    media: {
      liveSource,
      streamAvailable:
        liveSource.source === "camera" ? liveSource.cameraAvailable && Boolean(streamSource) : (
          binaryStateForDevice(hass, registrySnapshot, descriptor.deviceId, "stream_available") ||
          booleanAttribute(cameraEntity?.attributes.stream_available)
        ),
      streamSource,
      snapshotUrl: stringValue(cameraEntity?.attributes.snapshot_url),
      capture,
      previewUrl: stringValue(cameraEntity?.attributes.preview_url),
      localIntercomUrl: stringValue(cameraEntity?.attributes.bridge_local_intercom_url),
      onvifStreamUrl: stringValue(cameraEntity?.attributes.bridge_onvif_stream_url),
      onvifSnapshotUrl: stringValue(cameraEntity?.attributes.bridge_onvif_snapshot_url),
      recommendedProfile: stringValue(cameraEntity?.attributes.recommended_profile),
      recommendedHaIntegration:
        sensorStateForDevice(
          hass,
          registrySnapshot,
          descriptor.deviceId,
          "recommended_ha_integration",
        ) ?? null,
      preferredVideoProfile: stringValue(cameraEntity?.attributes.preferred_video_profile),
      preferredVideoSource: stringValue(cameraEntity?.attributes.preferred_video_source),
      resolution:
        sensorStateForDevice(hass, registrySnapshot, descriptor.deviceId, "main_resolution") ?? "-",
      codec: sensorStateForDevice(hass, registrySnapshot, descriptor.deviceId, "main_codec") ?? "-",
      frameRate:
        sensorStateForDevice(hass, registrySnapshot, descriptor.deviceId, "frame_rate") ?? "-",
      bitrate:
        sensorStateForDevice(hass, registrySnapshot, descriptor.deviceId, "bitrate") ?? "-",
      profile:
        sensorStateForDevice(hass, registrySnapshot, descriptor.deviceId, "recommended_profile") ??
        "auto",
      audioCodec:
        sensorStateForDevice(hass, registrySnapshot, descriptor.deviceId, "audio_codec") ?? "none",
      profiles: bridgeProfilesForEntity(cameraEntity),
    },
    controls,
    features,
    capabilities: buildCameraCapabilities(
      parseChannelNumber(descriptor.deviceId),
      controls,
      features,
      archiveAttributes,
    ),
  };
}

export function discoverNvrDrives(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  nvrDeviceId: string,
  nvrHaDeviceId: string | null,
  roomLabel: string,
): NvrDriveModel[] {
  if (registrySnapshot && nvrHaDeviceId) {
    const drives = childRegistryDeviceIds(registrySnapshot, nvrHaDeviceId)
      .map((haDeviceId) => buildRegistryDriveModel(hass, registrySnapshot, haDeviceId, nvrDeviceId, roomLabel))
      .filter((drive): drive is NvrDriveModel => drive !== null)
      .sort((left, right) => left.label.localeCompare(right.label));
    if (drives.length > 0) {
      return drives;
    }
  }

  const diskIds = discoverChildDeviceIds(
    hass,
    new RegExp(`^[^.]+\\.(${escapeRegExp(nvrDeviceId)}_disk_\\d+)_`),
  );

  return [...diskIds]
    .sort((left, right) => left.localeCompare(right))
    .map((diskId) => {
      const slot = parseSuffixNumber(diskId, /_disk_(\d+)$/);
      return {
        kind: "nvr_disk",
        deviceId: diskId,
        rootDeviceId: nvrDeviceId,
        haDeviceId: null,
        haParentDeviceId: nvrHaDeviceId,
        label: `Drive ${slot ?? "--"}`,
        roomLabel,
        online: binaryStateForDevice(hass, registrySnapshot, diskId, "online"),
        bridgeBaseUrl: null,
        eventsUrl: null,
        metadata: buildDeviceMetadata(hass, registrySnapshot, diskId),
        diagnostics: buildDeviceDiagnostics(hass, registrySnapshot, diskId),
        slot,
        stateText: sensorStateForDevice(hass, registrySnapshot, diskId, "state") ?? null,
        totalBytes: sensorNumberStateForDevice(hass, registrySnapshot, diskId, "total_bytes"),
        usedBytes: sensorNumberStateForDevice(hass, registrySnapshot, diskId, "used_bytes"),
        usedPercent: sensorNumberStateForDevice(hass, registrySnapshot, diskId, "used_percent"),
        healthy: !binaryStateForDevice(hass, registrySnapshot, diskId, "disk_fault"),
      };
    });
}

export function discoverVtoSubDevices(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  descriptor: BridgeDescriptor,
  vto: BridgeCameraDeviceBase,
  intercom: BridgeIntercomSummary | null,
): VtoSubDeviceModel[] {
  if (registrySnapshot && descriptor.haDeviceId) {
    const subDevices = childRegistryDeviceIds(registrySnapshot, descriptor.haDeviceId)
      .map((haDeviceId) =>
        buildRegistryVtoSubDeviceModel(
          hass,
          registrySnapshot,
          haDeviceId,
          vto,
          intercom,
        ),
      )
      .filter((device): device is VtoSubDeviceModel => device !== null)
      .sort((left, right) => left.label.localeCompare(right.label));
    if (subDevices.length > 0) {
      return subDevices;
    }
  }

  const lockIds = discoverChildDeviceIds(
    hass,
    new RegExp(`^[^.]+\\.(${escapeRegExp(vto.deviceId)}_lock_\\d+)_`),
  );
  for (const lockUrl of intercom?.lockUrls ?? []) {
    const match = lockUrl.match(/\/locks\/(\d+)\/unlock/);
    if (!match?.[1]) {
      continue;
    }
    const index = Number.parseInt(match[1], 10);
    if (!Number.isFinite(index) || index < 0) {
      continue;
    }
    lockIds.add(`${vto.deviceId}_lock_${String(index).padStart(2, "0")}`);
  }

  const alarmIds = discoverChildDeviceIds(
    hass,
    new RegExp(`^[^.]+\\.(${escapeRegExp(vto.deviceId)}_alarm_\\d+)_`),
  );

  const locks: VtoLockModel[] = [...lockIds]
    .sort((left, right) => left.localeCompare(right))
    .map((lockId) => buildVtoLockModel(hass, registrySnapshot, vto, intercom, lockId));
  const alarms: VtoAlarmModel[] = [...alarmIds]
    .sort((left, right) => left.localeCompare(right))
    .map((alarmId) => buildVtoAlarmModel(hass, registrySnapshot, vto, alarmId));

  return [...locks, ...alarms];
}

export function buildVtoLockModel(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  vto: BridgeCameraDeviceBase,
  intercom: BridgeIntercomSummary | null,
  deviceId: string,
): VtoLockModel {
  const slot = parseSuffixNumber(deviceId, /_lock_(\d+)$/);
  const buttonKey = slot === null ? null : `unlock_${slot + 1}`;
  const unlockButtonEntityId = buttonKey
    ? resolveEntityId(hass, registrySnapshot, "button", vto.deviceId, buttonKey) ??
      buttonEntityId(vto.deviceId, buttonKey)
    : "";
  const unlockActionUrl =
    slot !== null && slot < (intercom?.lockUrls.length ?? 0)
      ? intercom?.lockUrls[slot] ?? null
      : null;

  return {
    kind: "vto_lock",
    deviceId,
    rootDeviceId: vto.deviceId,
    haDeviceId: null,
    haParentDeviceId: vto.haDeviceId,
    label: inferChildLabel(hass, deviceId, `Door ${(slot ?? 0) + 1}`),
    roomLabel: vto.roomLabel,
    online: binaryStateForDevice(hass, registrySnapshot, deviceId, "online") || vto.online,
    bridgeBaseUrl: vto.bridgeBaseUrl,
    eventsUrl: vto.eventsUrl,
    metadata: buildDeviceMetadata(hass, registrySnapshot, deviceId),
    diagnostics: buildDeviceDiagnostics(hass, registrySnapshot, deviceId),
    slot,
    stateText: sensorStateForDevice(hass, registrySnapshot, deviceId, "state") ?? null,
    sensorEnabled: binaryStateForDevice(hass, registrySnapshot, deviceId, "sensor_enabled"),
    lockMode: sensorStateForDevice(hass, registrySnapshot, deviceId, "lock_mode") ?? null,
    unlockHoldInterval:
      sensorStateForDevice(hass, registrySnapshot, deviceId, "unlock_hold_interval") ?? null,
    unlockButtonEntityId,
    unlockActionUrl,
    hasUnlockButtonEntity:
      !!unlockButtonEntityId && entityById(hass, unlockButtonEntityId) !== undefined,
  };
}

export function buildVtoAlarmModel(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  vto: BridgeCameraDeviceBase,
  deviceId: string,
): VtoAlarmModel {
  const slot = parseSuffixNumber(deviceId, /_alarm_(\d+)$/);
  return {
    kind: "vto_alarm",
    deviceId,
    rootDeviceId: vto.deviceId,
    haDeviceId: null,
    haParentDeviceId: vto.haDeviceId,
    label: inferChildLabel(hass, deviceId, `Alarm ${(slot ?? 0) + 1}`),
    roomLabel: vto.roomLabel,
    online: binaryStateForDevice(hass, registrySnapshot, deviceId, "online") || vto.online,
    bridgeBaseUrl: vto.bridgeBaseUrl,
    eventsUrl: vto.eventsUrl,
    metadata: buildDeviceMetadata(hass, registrySnapshot, deviceId),
    diagnostics: buildDeviceDiagnostics(hass, registrySnapshot, deviceId),
    slot,
    active: binaryStateForDevice(hass, registrySnapshot, deviceId, "active"),
    enabled: binaryStateForDevice(hass, registrySnapshot, deviceId, "enabled"),
    senseMethod: sensorStateForDevice(hass, registrySnapshot, deviceId, "sense_method") ?? null,
  };
}

export function buildDetectionState(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  deviceId: string,
): BridgeDetectionState {
  return {
    motion: binaryStateForDevice(hass, registrySnapshot, deviceId, "motion"),
    human: binaryStateForDevice(hass, registrySnapshot, deviceId, "human"),
    vehicle: binaryStateForDevice(hass, registrySnapshot, deviceId, "vehicle"),
    tripwire: binaryStateForDevice(hass, registrySnapshot, deviceId, "tripwire"),
    intrusion: binaryStateForDevice(hass, registrySnapshot, deviceId, "intrusion"),
  };
}

export function buildDeviceMetadata(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  deviceId: string,
): BridgeDeviceMetadataModel {
  return {
    manufacturer: sensorStateForDevice(hass, registrySnapshot, deviceId, "manufacturer") ?? null,
    model: sensorStateForDevice(hass, registrySnapshot, deviceId, "model") ?? null,
    serial: sensorStateForDevice(hass, registrySnapshot, deviceId, "serial") ?? null,
    firmware: sensorStateForDevice(hass, registrySnapshot, deviceId, "firmware") ?? null,
    buildDate: sensorStateForDevice(hass, registrySnapshot, deviceId, "build_date") ?? null,
  };
}

export function buildDeviceDiagnostics(
  hass: HomeAssistant,
  registrySnapshot: RegistrySnapshot | null | undefined,
  deviceId: string,
): BridgeDeviceDiagnosticsModel {
  return {
    channel: sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "channel"),
    channelCount: sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "channel_count"),
    diskCount: sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "disk_count"),
    lockCount: sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "lock_count"),
    totalBytes: sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "total_bytes"),
    usedBytes: sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "used_bytes"),
    freeBytes: sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "free_bytes"),
    usedPercent: sensorNumberStateForDevice(hass, registrySnapshot, deviceId, "used_percent"),
    mainCodec: sensorStateForDevice(hass, registrySnapshot, deviceId, "main_codec") ?? null,
    mainResolution:
      sensorStateForDevice(hass, registrySnapshot, deviceId, "main_resolution") ?? null,
    subCodec: sensorStateForDevice(hass, registrySnapshot, deviceId, "sub_codec") ?? null,
    subResolution:
      sensorStateForDevice(hass, registrySnapshot, deviceId, "sub_resolution") ?? null,
    audioCodec: sensorStateForDevice(hass, registrySnapshot, deviceId, "audio_codec") ?? null,
    nvrConfigWritable: optionalBinaryStateForDevice(
      hass,
      registrySnapshot,
      deviceId,
      "nvr_config_writable",
    ),
    nvrConfigReason:
      sensorStateForDevice(hass, registrySnapshot, deviceId, "nvr_config_reason") ?? null,
    directIPCConfigured: optionalBinaryStateForDevice(
      hass,
      registrySnapshot,
      deviceId,
      "direct_ipc_configured",
    ),
    directIPCConfiguredIP:
      sensorStateForDevice(hass, registrySnapshot, deviceId, "direct_ipc_configured_ip") ?? null,
    directIPCIP:
      sensorStateForDevice(hass, registrySnapshot, deviceId, "direct_ipc_ip") ?? null,
    directIPCModel:
      sensorStateForDevice(hass, registrySnapshot, deviceId, "direct_ipc_model") ?? null,
    catalog: {
      recommendedProfile:
        sensorStateForDevice(hass, registrySnapshot, deviceId, "recommended_profile") ?? null,
      recommendedHaIntegration:
        sensorStateForDevice(
          hass,
          registrySnapshot,
          deviceId,
          "recommended_ha_integration",
        ) ?? null,
      recommendedHaReason:
        sensorStateForDevice(hass, registrySnapshot, deviceId, "recommended_ha_reason") ?? null,
    },
    onvif: {
      h264Available: optionalBinaryStateForDevice(
        hass,
        registrySnapshot,
        deviceId,
        "onvif_h264_available",
      ),
      profileName:
        sensorStateForDevice(hass, registrySnapshot, deviceId, "onvif_profile_name") ?? null,
      profileToken:
        sensorStateForDevice(hass, registrySnapshot, deviceId, "onvif_profile_token") ?? null,
    },
  };
}
