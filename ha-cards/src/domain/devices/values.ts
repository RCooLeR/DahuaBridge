import {
  binarySensorEntityId,
  buttonEntityId,
  numberEntityId,
  sensorEntityId,
  switchEntityId,
} from "../../ha/entity-id";
import type { RegistrySnapshot } from "../../ha/registry";
import {
  entityBooleanState,
  entityById,
  entityNumberState,
  entityState,
} from "../../ha/state";
import type { HomeAssistant } from "../../types/home-assistant";

// Value parsers and per-device entity state lookups shared by the device modules.

export function sum(values: Array<number | null>): number | null {
  const filtered = values.filter((value): value is number => value !== null);
  if (filtered.length === 0) {
    return null;
  }
  return filtered.reduce((total, value) => total + value, 0);
}

export function average(values: Array<number | null>): number | null {
  const filtered = values.filter((value): value is number => value !== null);
  if (filtered.length === 0) {
    return null;
  }
  return filtered.reduce((total, value) => total + value, 0) / filtered.length;
}

export function preferredString(values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    if (!value) {
      continue;
    }
    const text = value.trim();
    if (!text) {
      continue;
    }
    return text;
  }
  return null;
}

export function preferredRoomLabel(
  values: Array<string | null | undefined>,
  fallback: string,
): string {
  for (const value of values) {
    if (!value) {
      continue;
    }
    const text = value.trim();
    if (!text || text === "Unassigned") {
      continue;
    }
    return text;
  }
  return fallback;
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

export function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

export function numberArray(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is number => typeof item === "number" && Number.isFinite(item));
}

export function numberValue(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function booleanValue(value: unknown): boolean {
  return value === true;
}

export function booleanOrNull(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

export function booleanAttribute(value: unknown): boolean {
  return value === true || value === "true" || value === "on";
}

export function optionalEntityBooleanState(
  hass: HomeAssistant,
  entityId: string,
): boolean | null {
  if (entityById(hass, entityId) === undefined) {
    return null;
  }
  return entityBooleanState(hass, entityId);
}

export type EntityDomain = "binary_sensor" | "sensor" | "button" | "number" | "switch";

export function resolveEntityId(
  hass: HomeAssistant,
  snapshot: RegistrySnapshot | null | undefined,
  domain: EntityDomain,
  deviceId: string,
  key: string,
): string | null {
  const generated = generatedEntityIdForDomain(domain, deviceId, key);
  if (entityById(hass, generated) !== undefined) {
    return generated;
  }

  const uniqueId = `${deviceId}_${key}`;
  const fromUniqueId = snapshot?.entitiesByUniqueId.get(uniqueId)?.entity_id ?? null;
  if (fromUniqueId && entityById(hass, fromUniqueId) !== undefined) {
    return fromUniqueId;
  }

  return null;
}

export function generatedEntityIdForDomain(
  domain: EntityDomain,
  deviceId: string,
  key: string,
): string {
  switch (domain) {
    case "binary_sensor":
      return binarySensorEntityId(deviceId, key);
    case "sensor":
      return sensorEntityId(deviceId, key);
    case "button":
      return buttonEntityId(deviceId, key);
    case "number":
      return numberEntityId(deviceId, key);
    case "switch":
      return switchEntityId(deviceId, key);
  }
}

export function sensorStateForDevice(
  hass: HomeAssistant,
  snapshot: RegistrySnapshot | null | undefined,
  deviceId: string,
  key: string,
): string | null {
  const entityId = resolveEntityId(hass, snapshot, "sensor", deviceId, key);
  return entityId ? entityState(hass, entityId) ?? null : null;
}

export function sensorNumberStateForDevice(
  hass: HomeAssistant,
  snapshot: RegistrySnapshot | null | undefined,
  deviceId: string,
  key: string,
): number | null {
  const entityId = resolveEntityId(hass, snapshot, "sensor", deviceId, key);
  return entityId ? entityNumberState(hass, entityId) : null;
}

export function binaryStateForDevice(
  hass: HomeAssistant,
  snapshot: RegistrySnapshot | null | undefined,
  deviceId: string,
  key: string,
): boolean {
  const entityId = resolveEntityId(hass, snapshot, "binary_sensor", deviceId, key);
  return entityId ? entityBooleanState(hass, entityId) : false;
}

export function optionalBinaryStateForDevice(
  hass: HomeAssistant,
  snapshot: RegistrySnapshot | null | undefined,
  deviceId: string,
  key: string,
): boolean | null {
  const entityId = resolveEntityId(hass, snapshot, "binary_sensor", deviceId, key);
  if (!entityId) {
    return null;
  }
  return optionalEntityBooleanState(hass, entityId);
}
