import {
  binarySensorEntityId,
  parseChannelNumber,
  sensorEntityId,
} from "../../ha/entity-id";
import { entityById } from "../../ha/state";
import type { HassEntity, HomeAssistant } from "../../types/home-assistant";

import { bridgeIntercomForEntity } from "./entity-attributes";
import { stringValue } from "./values";

// Bridge device id, kind and root inference from entity attributes and ids.

export interface BridgeDescriptor {
  entity: HassEntity;
  cameraEntityId: string;
  deviceId: string;
  rootDeviceId: string;
  haDeviceId: string | null;
  haParentDeviceId: string | null;
  kind: "nvr_channel" | "ipc" | "vto";
  label: string;
  roomLabel: string;
}

export interface InferredBridgeDescriptor {
  deviceId: string;
  rootDeviceId: string;
  kind: "nvr_channel" | "ipc" | "vto";
}

export function bridgeBaseUrlForEntity(entity: HassEntity | undefined): string | null {
  return stringValue(entity?.attributes.bridge_base_url);
}

export function bridgeEventsUrlForEntity(entity: HassEntity | undefined): string | null {
  return stringValue(entity?.attributes.bridge_events_url);
}

export function bridgeDeviceIdForEntity(entity: HassEntity | undefined): string | null {
  return stringValue(entity?.attributes.bridge_device_id);
}

export function bridgeRootDeviceIdForEntity(entity: HassEntity | undefined): string | null {
  return stringValue(entity?.attributes.bridge_root_device_id) ?? bridgeDeviceIdForEntity(entity);
}

export function bridgeDeviceKindForEntity(entity: HassEntity | undefined): string | null {
  return stringValue(entity?.attributes.bridge_device_kind);
}

export function bridgeDeviceNameForEntity(entity: HassEntity | undefined): string | null {
  return stringValue(entity?.attributes.bridge_device_name);
}

export function bridgeChannelForEntity(entity: HassEntity | undefined): number | null {
  const value = entity?.attributes.bridge_channel;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function inferDeviceIdFromCameraEntityId(entityId: string): string | null {
  const match = entityId.match(/^camera\.(.+)_camera$/);
  return match?.[1] ?? null;
}

export function inferRootDeviceId(deviceId: string | null): string | null {
  if (!deviceId) {
    return null;
  }

  const channelMatch = deviceId.match(/^(.*)_channel_\d+$/);
  if (channelMatch?.[1]) {
    return channelMatch[1];
  }

  return deviceId;
}

export function inferBridgeDeviceKind(
  hass: HomeAssistant,
  entity: HassEntity,
  deviceId: string | null,
  inferred?: InferredBridgeDescriptor | null,
): "nvr_channel" | "ipc" | "vto" | null {
  const explicit = bridgeDeviceKindForEntity(entity);
  if (explicit === "nvr_channel" || explicit === "ipc" || explicit === "vto") {
    return explicit;
  }
  if (inferred) {
    return inferred.kind;
  }
  if (!deviceId) {
    return null;
  }

  if (parseChannelNumber(deviceId) !== null) {
    return "nvr_channel";
  }

  if (
    entityById(hass, sensorEntityId(deviceId, "call_state")) ||
    entityById(hass, binarySensorEntityId(deviceId, "doorbell")) ||
    bridgeIntercomForEntity(entity)
  ) {
    return "vto";
  }

  return "ipc";
}

export function inferBridgeDescriptor(
  hass: HomeAssistant,
  entity: HassEntity,
): InferredBridgeDescriptor | null {
  const bridgePath = firstBridgeResourcePath(
    stringValue(entity.attributes.snapshot_url),
    stringValue(entity.attributes.stream_source),
  );
  if (!bridgePath) {
    return null;
  }

  const nvrMatch = bridgePath.match(/\/api\/v1\/nvr\/([^/]+)\/channels\/(\d+)\//);
  if (nvrMatch) {
    const rootDeviceId = nvrMatch[1];
    const channel = Number.parseInt(nvrMatch[2], 10);
    if (!Number.isFinite(channel) || channel <= 0) {
      return null;
    }

    const deviceId =
      findChannelDeviceId(hass, rootDeviceId, channel) ??
      formatChannelDeviceId(rootDeviceId, bridgeChannelForEntity(entity) ?? channel);
    return {
      deviceId,
      rootDeviceId,
      kind: "nvr_channel",
    };
  }

  const ipcMatch = bridgePath.match(/\/api\/v1\/ipc\/([^/]+)\//);
  if (ipcMatch) {
    const deviceId = ipcMatch[1];
    return {
      deviceId,
      rootDeviceId: deviceId,
      kind: "ipc",
    };
  }

  const vtoMatch = bridgePath.match(/\/api\/v1\/vto\/([^/]+)\//);
  if (vtoMatch) {
    const deviceId = vtoMatch[1];
    return {
      deviceId,
      rootDeviceId: deviceId,
      kind: "vto",
    };
  }

  return null;
}

export function firstBridgeResourcePath(...values: Array<string | null>): string | null {
  for (const value of values) {
    if (!value) {
      continue;
    }

    try {
      return new URL(value).pathname;
    } catch {
      if (value.startsWith("/")) {
        return value;
      }
    }
  }

  return null;
}

export function findChannelDeviceId(
  hass: HomeAssistant,
  rootDeviceId: string,
  channel: number,
): string | null {
  const needle = `${rootDeviceId}_channel_`;
  for (const entityId of Object.keys(hass.states)) {
    const candidate = inferDeviceIdFromEntityId(entityId);
    if (!candidate || !candidate.startsWith(needle)) {
      continue;
    }
    if (parseChannelNumber(candidate) === channel) {
      return candidate;
    }
  }

  return null;
}

export function inferDeviceIdFromEntityId(entityId: string): string | null {
  const match = entityId.match(/^[^.]+\.(.+?)(?:_[a-z0-9]+)+$/);
  return match?.[1] ?? null;
}

export function formatChannelDeviceId(rootDeviceId: string, channel: number): string {
  return `${rootDeviceId}_channel_${String(channel).padStart(2, "0")}`;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseSuffixNumber(deviceId: string, pattern: RegExp): number | null {
  const match = deviceId.match(pattern);
  if (!match?.[1]) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}
