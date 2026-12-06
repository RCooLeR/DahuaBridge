import { parseChannelNumber } from "../../ha/entity-id";
import {
  areaNameForEntity,
  deviceNameForEntity,
  type RegistrySnapshot,
} from "../../ha/registry";
import { entityFriendlyName } from "../../ha/state";
import type { HomeAssistant } from "../../types/home-assistant";
import { buildCameraArchiveCapabilities } from "../archive";
import { buildCameraAuxCapabilities } from "../camera-aux";

import type {
  BridgeFeatureSummary,
  BridgeControlsSummary,
  BridgeIntercomSummary,
  CameraCapabilityModel,
  VtoCapabilityModel,
  NvrChannelModel,
  IpcModel,
  VtoModel,
  CameraDeviceModel,
  NvrRoomGroupModel,
  SiteRoomGroupModel,
  BridgeTopologyModel,
} from "./device-types";
import {
  type BridgeArchiveAttributeSummary,
  withArchiveFallbackFeatures,
} from "./entity-attributes";
import {
  type BridgeDescriptor,
  bridgeDeviceIdForEntity,
  bridgeRootDeviceIdForEntity,
  bridgeDeviceNameForEntity,
  inferDeviceIdFromCameraEntityId,
  inferRootDeviceId,
  inferBridgeDeviceKind,
  inferBridgeDescriptor,
} from "./entity-identity";
import {
  buildNvrChannelModel,
  buildIpcModel,
  buildVtoModel,
  buildNvrModel,
} from "./device-builders";

// Discovers the bridge topology (NVRs, channels, IPCs, VTOs, room groups) from Home Assistant state.

export function discoverBridgeTopology(
  hass: HomeAssistant,
  registrySnapshot?: RegistrySnapshot | null,
): BridgeTopologyModel {
  const descriptors = discoverBridgeDescriptors(hass, registrySnapshot);

  const channels = descriptors
    .filter((descriptor) => descriptor.kind === "nvr_channel")
    .map((descriptor) => buildNvrChannelModel(hass, registrySnapshot, descriptor))
    .sort(compareCameraDevices);

  const ipcs = descriptors
    .filter((descriptor) => descriptor.kind === "ipc")
    .map((descriptor) => buildIpcModel(hass, registrySnapshot, descriptor))
    .sort(compareCameraDevices);

  const vtos = descriptors
    .filter((descriptor) => descriptor.kind === "vto")
    .map((descriptor) => buildVtoModel(hass, registrySnapshot, descriptor))
    .sort((left, right) => left.label.localeCompare(right.label));

  const nvrIds = [...new Set(channels.map((channel) => channel.rootDeviceId))];
  const nvrs = nvrIds
    .map((deviceId) => buildNvrModel(hass, registrySnapshot, deviceId, channels))
    .sort((left, right) => left.label.localeCompare(right.label));
  const roomGroups = buildSiteRoomGroups([...channels, ...ipcs], vtos);

  return {
    cameras: [...channels, ...ipcs],
    nvrs,
    ipcs,
    vtos,
    roomGroups,
  };
}

export function discoverBridgeDescriptors(
  hass: HomeAssistant,
  registrySnapshot?: RegistrySnapshot | null,
): BridgeDescriptor[] {
  return Object.values(hass.states)
    .filter((entity) => entity.entity_id.startsWith("camera.") && entity.attributes.restored !== true)
    .map((entity) => {
      const inferred = inferBridgeDescriptor(hass, entity);
      const deviceId =
        bridgeDeviceIdForEntity(entity) ??
        inferDeviceIdFromCameraEntityId(entity.entity_id) ??
        inferred?.deviceId ??
        null;
      const rootDeviceId =
        bridgeRootDeviceIdForEntity(entity) ??
        inferred?.rootDeviceId ??
        inferRootDeviceId(deviceId);
      const haDeviceId = registrySnapshot?.entitiesByEntityId.get(entity.entity_id)?.device_id ?? null;
      const haParentDeviceId =
        haDeviceId ? (registrySnapshot?.devicesById.get(haDeviceId)?.via_device_id ?? null) : null;
      return {
        entity,
        cameraEntityId: entity.entity_id,
        deviceId,
        rootDeviceId,
        haDeviceId,
        haParentDeviceId,
        kind: inferBridgeDeviceKind(hass, entity, deviceId, inferred),
        label:
          deviceNameForEntity(registrySnapshot, entity.entity_id) ??
          bridgeDeviceNameForEntity(entity) ??
          entityFriendlyName(entity) ??
          deviceId ??
          entity.entity_id,
        roomLabel: areaNameForEntity(registrySnapshot, entity.entity_id) ?? "Unassigned",
      };
    })
    .filter(
      (
        item,
      ): item is BridgeDescriptor =>
        item.deviceId !== null &&
        item.rootDeviceId !== null &&
        item.kind !== null,
    );
}

export function compareCameraDevices(left: CameraDeviceModel, right: CameraDeviceModel): number {
  return (
    left.rootDeviceId.localeCompare(right.rootDeviceId) ||
    left.roomLabel.localeCompare(right.roomLabel) ||
    (parseChannelNumber(left.deviceId) ?? Number.MAX_SAFE_INTEGER) -
      (parseChannelNumber(right.deviceId) ?? Number.MAX_SAFE_INTEGER) ||
    left.label.localeCompare(right.label)
  );
}

export function buildCameraCapabilities(
  channelNumber: number | null,
  controls: BridgeControlsSummary | null,
  features: BridgeFeatureSummary[],
  archiveAttributes: BridgeArchiveAttributeSummary,
): CameraCapabilityModel {
  const archiveFeatures = withArchiveFallbackFeatures(features, archiveAttributes);
  return {
    archive: buildCameraArchiveCapabilities(channelNumber, archiveFeatures),
    ptz: controls?.ptz ?? null,
    aux: buildCameraAuxCapabilities(controls?.aux ?? null, features),
    recording: controls?.recording ?? null,
    audio: {
      supported: controls?.audio?.supported === true,
      playback: {
        supported: controls?.audio?.playbackSupported === true,
        siren: controls?.audio?.playbackSiren === true,
        quickReply: controls?.audio?.playbackQuickReply === true,
        formats: controls?.audio?.playbackFormats ?? [],
        fileCount: controls?.audio?.playbackFileCount ?? null,
      },
    },
    validationNotes: controls?.validationNotes ?? [],
  };
}

export function buildVtoCapabilities(
  intercom: BridgeIntercomSummary | null,
): VtoCapabilityModel {
  return {
    answerSupported: intercom?.supportsVtoCallAnswer === true && !!intercom.answerUrl,
    hangupSupported: intercom?.supportsHangup === true && !!intercom.hangupUrl,
    unlockSupported: intercom?.supportsUnlock === true && intercom.lockUrls.length > 0,
    resetSupported:
      intercom?.supportsBridgeSessionReset === true && !!intercom.bridgeSessionResetUrl,
    browserMicrophoneSupported: intercom?.supportsBrowserMicrophone === true,
    bridgeAudioUplinkSupported: intercom?.supportsBridgeAudioUplink === true,
    bridgeAudioOutputSupported: intercom?.supportsBridgeAudioOutput === true,
    externalAudioExportSupported: intercom?.supportsExternalAudioExport === true,
    recordingSupported:
      intercom?.supportsVtoRecordingControl === true && !!intercom.recordingUrl,
    talkbackSupported: intercom?.supportsVtoTalkback === true,
    fullCallAcceptanceSupported: intercom?.supportsFullCallAcceptance === true,
    resetUrl: intercom?.bridgeSessionResetUrl ?? null,
    enableExternalUplinkUrl: intercom?.externalUplinkEnableUrl ?? null,
    disableExternalUplinkUrl: intercom?.externalUplinkDisableUrl ?? null,
    validationNotes: intercom?.validationNotes ?? [],
  };
}

export function buildNvrRoomGroups(
  nvrDeviceId: string,
  channels: NvrChannelModel[],
): NvrRoomGroupModel[] {
  const rooms = new Map<string, NvrChannelModel[]>();
  for (const channel of channels) {
    const existing = rooms.get(channel.roomLabel) ?? [];
    existing.push(channel);
    rooms.set(channel.roomLabel, existing);
  }

  return [...rooms.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([label, roomChannels]) => {
      const sortedChannels = [...roomChannels].sort(compareCameraDevices);
      return {
        id: `${nvrDeviceId}:${label}`,
        label,
        nvrDeviceId,
        channels: sortedChannels,
        onlineCount: sortedChannels.filter((channel) => channel.online).length,
        alertCount: sortedChannels.filter((channel) => hasDetections(channel)).length,
      };
    });
}

export function buildSiteRoomGroups(
  cameras: CameraDeviceModel[],
  vtos: VtoModel[],
): SiteRoomGroupModel[] {
  const groups = new Map<
    string,
    {
      cameras: CameraDeviceModel[];
      nvrChannels: NvrChannelModel[];
      ipcs: IpcModel[];
      vtos: VtoModel[];
    }
  >();

  const ensureGroup = (label: string) => {
    const existing = groups.get(label);
    if (existing) {
      return existing;
    }
    const next = {
      cameras: [] as CameraDeviceModel[],
      nvrChannels: [] as NvrChannelModel[],
      ipcs: [] as IpcModel[],
      vtos: [] as VtoModel[],
    };
    groups.set(label, next);
    return next;
  };

  for (const camera of cameras) {
    const group = ensureGroup(camera.roomLabel);
    group.cameras.push(camera);
    if (camera.kind === "nvr_channel") {
      group.nvrChannels.push(camera);
    } else {
      group.ipcs.push(camera);
    }
  }

  for (const vto of vtos) {
    ensureGroup(vto.roomLabel).vtos.push(vto);
  }

  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([label, group]) => ({
      id: label,
      label,
      cameras: [...group.cameras].sort(compareCameraDevices),
      nvrChannels: [...group.nvrChannels].sort(compareCameraDevices),
      ipcs: [...group.ipcs].sort(compareCameraDevices),
      vtos: [...group.vtos].sort((left, right) => left.label.localeCompare(right.label)),
    }));
}

export function hasDetections(camera: CameraDeviceModel): boolean {
  return (
    camera.detections.motion ||
    camera.detections.human ||
    camera.detections.vehicle ||
    camera.detections.tripwire ||
    camera.detections.intrusion
  );
}

export function inferChildLabel(
  hass: HomeAssistant,
  deviceId: string,
  fallback: string,
): string {
  for (const domain of ["sensor", "binary_sensor", "button"]) {
    for (const entityId of Object.keys(hass.states)) {
      if (!entityId.startsWith(`${domain}.${deviceId}_`)) {
        continue;
      }
      const label = entityFriendlyName(hass.states[entityId]);
      if (label && label !== entityId) {
        return label.replace(/\s+(State|Enabled|Online)$/i, "").trim();
      }
    }
  }
  return fallback;
}
