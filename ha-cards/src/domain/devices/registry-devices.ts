import { buttonEntityId } from "../../ha/entity-id";
import {
  areaNameForDevice,
  type DeviceRegistryEntry,
  deviceNameForDevice,
  type EntityRegistryEntry,
  type RegistrySnapshot,
} from "../../ha/registry";
import { entityById } from "../../ha/state";
import type { HomeAssistant } from "../../types/home-assistant";

import type {
  BridgeIntercomSummary,
  BridgeCameraDeviceBase,
  NvrDriveModel,
  VtoSubDeviceModel,
} from "./device-types";
import { parseSuffixNumber } from "./entity-identity";
import { inferChildLabel } from "./topology";
import {
  buildDeviceMetadata,
  buildDeviceDiagnostics,
} from "./device-builders";
import {
  stringValue,
  resolveEntityId,
} from "./values";

// Finds drives and VTO sub-devices through the Home Assistant device and entity registries.

export function discoverChildDeviceIds(hass: HomeAssistant, pattern: RegExp): Set<string> {
  const deviceIds = new Set<string>();
  for (const entityId of Object.keys(hass.states)) {
    const match = entityId.match(pattern);
    if (match?.[1]) {
      deviceIds.add(match[1]);
    }
  }
  return deviceIds;
}

export function childRegistryDeviceIds(
  snapshot: RegistrySnapshot,
  parentHaDeviceId: string,
): string[] {
  const childIds: string[] = [];
  for (const [haDeviceId, device] of snapshot.devicesById.entries()) {
    if (device.via_device_id === parentHaDeviceId) {
      childIds.push(haDeviceId);
    }
  }
  return childIds;
}

export function buildRegistryDriveModel(
  hass: HomeAssistant,
  snapshot: RegistrySnapshot,
  haDeviceId: string,
  nvrDeviceId: string,
  fallbackRoomLabel: string,
): NvrDriveModel | null {
  const group = registryDeviceEntityGroup(snapshot, haDeviceId);
  if (!isDriveRegistryGroup(group)) {
    return null;
  }

  const deviceId = inferBridgeDeviceIdFromRegistryGroup(group) ?? haDeviceId;
  const slot = parseSuffixNumber(deviceId, /(?:_disk_|_sd)(\d+)$/);
  return {
    kind: "nvr_disk",
    deviceId,
    rootDeviceId: nvrDeviceId,
    haDeviceId,
    haParentDeviceId: group.deviceEntry?.via_device_id ?? null,
    label:
      deviceNameForDevice(snapshot, haDeviceId) ??
      inferChildLabel(hass, deviceId, `Drive ${slot ?? "--"}`),
    roomLabel: areaNameForDevice(snapshot, haDeviceId) ?? fallbackRoomLabel,
    online: registryGroupBooleanValue(hass, group, "online") ?? false,
    bridgeBaseUrl: null,
    eventsUrl: null,
    metadata: buildDeviceMetadata(hass, snapshot, deviceId),
    diagnostics: buildDeviceDiagnostics(hass, snapshot, deviceId),
    slot,
    stateText: registryGroupStringValue(hass, group, "state"),
    totalBytes: registryGroupNumberValue(hass, group, "total_bytes"),
    usedBytes: registryGroupNumberValue(hass, group, "used_bytes"),
    usedPercent: registryGroupNumberValue(hass, group, "used_percent"),
    healthy: !(registryGroupBooleanValue(hass, group, "disk_fault") ?? false),
  };
}

export function buildRegistryVtoSubDeviceModel(
  hass: HomeAssistant,
  snapshot: RegistrySnapshot,
  haDeviceId: string,
  vto: BridgeCameraDeviceBase,
  intercom: BridgeIntercomSummary | null,
): VtoSubDeviceModel | null {
  const group = registryDeviceEntityGroup(snapshot, haDeviceId);
  const deviceId = inferBridgeDeviceIdFromRegistryGroup(group) ?? haDeviceId;
  const roomLabel = areaNameForDevice(snapshot, haDeviceId) ?? vto.roomLabel;
  const label = deviceNameForDevice(snapshot, haDeviceId);

  if (isVtoLockRegistryGroup(group)) {
    const slot = parseSuffixNumber(deviceId, /_lock_(\d+)$/);
    const buttonKey = slot === null ? null : `unlock_${slot + 1}`;
    const unlockButtonEntityId = buttonKey
      ? resolveEntityId(hass, snapshot, "button", vto.deviceId, buttonKey) ??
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
      haDeviceId,
      haParentDeviceId: group.deviceEntry?.via_device_id ?? vto.haDeviceId,
      label: label ?? inferChildLabel(hass, deviceId, `Door ${(slot ?? 0) + 1}`),
      roomLabel,
      online: (registryGroupBooleanValue(hass, group, "online") ?? false) || vto.online,
      bridgeBaseUrl: vto.bridgeBaseUrl,
      eventsUrl: vto.eventsUrl,
      metadata: buildDeviceMetadata(hass, snapshot, deviceId),
      diagnostics: buildDeviceDiagnostics(hass, snapshot, deviceId),
      slot,
      stateText: registryGroupStringValue(hass, group, "state"),
      sensorEnabled: registryGroupBooleanValue(hass, group, "sensor_enabled") ?? false,
      lockMode: registryGroupStringValue(hass, group, "lock_mode"),
      unlockHoldInterval: registryGroupStringValue(hass, group, "unlock_hold_interval"),
      unlockButtonEntityId,
      unlockActionUrl,
      hasUnlockButtonEntity:
        !!unlockButtonEntityId && entityById(hass, unlockButtonEntityId) !== undefined,
    };
  }

  if (isVtoAlarmRegistryGroup(group)) {
    const slot = parseSuffixNumber(deviceId, /_alarm_(\d+)$/);
    return {
      kind: "vto_alarm",
      deviceId,
      rootDeviceId: vto.deviceId,
      haDeviceId,
      haParentDeviceId: group.deviceEntry?.via_device_id ?? vto.haDeviceId,
      label: label ?? inferChildLabel(hass, deviceId, `Alarm ${(slot ?? 0) + 1}`),
      roomLabel,
      online: (registryGroupBooleanValue(hass, group, "online") ?? false) || vto.online,
      bridgeBaseUrl: vto.bridgeBaseUrl,
      eventsUrl: vto.eventsUrl,
      metadata: buildDeviceMetadata(hass, snapshot, deviceId),
      diagnostics: buildDeviceDiagnostics(hass, snapshot, deviceId),
      slot,
      active: registryGroupBooleanValue(hass, group, "active") ?? false,
      enabled: registryGroupBooleanValue(hass, group, "enabled") ?? false,
      senseMethod: registryGroupStringValue(hass, group, "sense_method"),
    };
  }

  return null;
}

export interface RegistryDeviceEntityGroup {
  haDeviceId: string;
  deviceEntry: DeviceRegistryEntry | undefined;
  entityEntries: EntityRegistryEntry[];
}

export function registryDeviceEntityGroup(
  snapshot: RegistrySnapshot,
  haDeviceId: string,
): RegistryDeviceEntityGroup {
  const entityEntries = [...snapshot.entitiesByEntityId.values()].filter(
    (entry) => entry.device_id === haDeviceId,
  );
  return {
    haDeviceId,
    deviceEntry: snapshot.devicesById.get(haDeviceId),
    entityEntries,
  };
}

export function inferBridgeDeviceIdFromRegistryGroup(
  group: RegistryDeviceEntityGroup,
): string | null {
  const uniqueIds = group.entityEntries
    .map((entry) => stringValue(entry.unique_id))
    .filter((value): value is string => value !== null);
  if (uniqueIds.length === 0) {
    return null;
  }
  if (uniqueIds.length === 1) {
    return uniqueIds[0]?.replace(/_(camera|online|active|enabled|state|total_bytes|used_bytes|used_percent|disk_fault|sensor_enabled|lock_mode|unlock_hold_interval|sense_method|call_state|doorbell|call|access|tamper|last_call_source|last_call_started_at|last_call_ended_at|last_call_duration_seconds)$/, "") ?? null;
  }
  const prefix = longestCommonPrefix(uniqueIds).replace(/_+$/, "");
  return prefix || null;
}

export function longestCommonPrefix(values: string[]): string {
  if (values.length === 0) {
    return "";
  }
  let prefix = values[0] ?? "";
  for (const value of values.slice(1)) {
    while (prefix && !value.startsWith(prefix)) {
      prefix = prefix.slice(0, -1);
    }
    if (!prefix) {
      return "";
    }
  }
  return prefix;
}

export function registryGroupBooleanValue(
  hass: HomeAssistant,
  group: RegistryDeviceEntityGroup,
  suffix: string,
): boolean | null {
  const state = registryGroupStateValue(hass, group, suffix);
  if (state === undefined) {
    return null;
  }
  return state === "on" || state === "true";
}

export function registryGroupNumberValue(
  hass: HomeAssistant,
  group: RegistryDeviceEntityGroup,
  suffix: string,
): number | null {
  const state = registryGroupStateValue(hass, group, suffix);
  if (!state) {
    return null;
  }
  const parsed = Number.parseFloat(state);
  return Number.isFinite(parsed) ? parsed : null;
}

export function registryGroupStringValue(
  hass: HomeAssistant,
  group: RegistryDeviceEntityGroup,
  suffix: string,
): string | null {
  const state = registryGroupStateValue(hass, group, suffix);
  return state?.trim() ? state : null;
}

export function registryGroupStateValue(
  hass: HomeAssistant,
  group: RegistryDeviceEntityGroup,
  suffix: string,
): string | undefined {
  const entry = group.entityEntries.find((candidate) =>
    stringValue(candidate.unique_id)?.endsWith(`_${suffix}`),
  );
  return entry ? hass.states[entry.entity_id]?.state : undefined;
}

export function isDriveRegistryGroup(group: RegistryDeviceEntityGroup): boolean {
  return (
    hasRegistryGroupSuffix(group, "total_bytes") ||
    hasRegistryGroupSuffix(group, "used_bytes") ||
    hasRegistryGroupSuffix(group, "used_percent")
  );
}

export function isVtoLockRegistryGroup(group: RegistryDeviceEntityGroup): boolean {
  return (
    hasRegistryGroupSuffix(group, "lock_mode") ||
    hasRegistryGroupSuffix(group, "unlock_hold_interval") ||
    hasRegistryGroupSuffix(group, "sensor_enabled")
  );
}

export function isVtoAlarmRegistryGroup(group: RegistryDeviceEntityGroup): boolean {
  return (
    hasRegistryGroupSuffix(group, "sense_method") ||
    (hasRegistryGroupSuffix(group, "enabled") && hasRegistryGroupSuffix(group, "active"))
  );
}

export function hasRegistryGroupSuffix(
  group: RegistryDeviceEntityGroup,
  suffix: string,
): boolean {
  return group.entityEntries.some((entry) =>
    stringValue(entry.unique_id)?.endsWith(`_${suffix}`) === true,
  );
}
