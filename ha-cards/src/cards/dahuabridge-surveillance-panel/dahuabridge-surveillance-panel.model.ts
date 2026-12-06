import type {
    NvrPlaybackSessionModel,
    NvrArchiveRecordingModel,
} from "../../domain/archive";
import type {BridgeIntercomSnapshot} from "../../ha/bridge-intercom";
import type {CameraViewModel} from "../../domain/model";
import type {Localizer} from "../../localization";
import {EVENT_FILTER_ALL} from "./surveillance-panel-state";

export const BRIDGE_LOGO_URL = new URL("../../assets/logo-white.png?no-inline", import.meta.url).href;

export const EVENT_WINDOW_OPTIONS = [
    {hours: 1, label: "1H"},
    {hours: 6, label: "6H"},
    {hours: 24, label: "24H"},
    {hours: 168, label: "7D"},
] as const;

export const ARCHIVE_EVENT_TYPE_OPTIONS = [
    {value: EVENT_FILTER_ALL, labelKey: "archive.event.all"},
    {value: "smdTypeHuman", labelKey: "archive.event.human"},
    {value: "smdTypeVehicle", labelKey: "archive.event.vehicle"},
    {value: "smdTypeAnimal", labelKey: "archive.event.animal"},
    {value: "CrossLineDetection", labelKey: "archive.event.crossLine"},
    {value: "CrossRegionDetection", labelKey: "archive.event.crossRegion"},
] as const;

export const ACTION_STATE_OVERRIDE_TTL_MS = 10_000;

export function isValidPlaybackSnapshotRange(startTime: Date, endTime: Date, seekTime: Date): boolean {
    return (
        !Number.isNaN(startTime.getTime()) &&
        !Number.isNaN(endTime.getTime()) &&
        !Number.isNaN(seekTime.getTime()) &&
        endTime > startTime &&
        seekTime >= startTime &&
        seekTime <= endTime
    );
}

export interface TimedActionStateOverride {
    active: boolean;
    expiresAt: number;
}

export interface SelectedPlaybackState {
    sourceDeviceId: string;
    recording: NvrArchiveRecordingModel | null;
    session: NvrPlaybackSessionModel;
    nativeStreamSource: string | null;
}

export const INITIAL_VTO_MICROPHONE_STATE: BridgeIntercomSnapshot = {
    enabled: false,
    phase: "idle",
    statusText: "Mic inactive",
    error: "",
};

export function hasCameraEventCounts(camera: CameraViewModel): boolean {
    return (
        camera.humanCount24h > 0 ||
        camera.vehicleCount24h > 0 ||
        camera.ivsCount24h > 0
    );
}

export function pageCountForItems(totalItems: number, pageSize: number): number {
    const safeSize = Math.max(1, Math.trunc(pageSize));
    return Math.max(1, Math.ceil(Math.max(0, totalItems) / safeSize));
}

export function localizedArchiveEventTypeOptions(t: Localizer): Array<{ value: string; label: string }> {
    return ARCHIVE_EVENT_TYPE_OPTIONS.map((option) => ({
        value: option.value,
        label: t(option.labelKey),
    }));
}

export function boundedPageIndex(page: number, pageCount: number): number {
    const safePage = Number.isFinite(page) ? Math.trunc(page) : 0;
    return Math.min(Math.max(safePage, 0), Math.max(pageCount - 1, 0));
}

export function slicePage<T>(items: readonly T[], page: number, pageSize: number): T[] {
    const safeSize = Math.max(1, Math.trunc(pageSize));
    const safePage = boundedPageIndex(page, pageCountForItems(items.length, safeSize));
    const start = safePage * safeSize;
    return items.slice(start, start + safeSize);
}

export function stringCameraEntityAttribute(camera: CameraViewModel, key: string): string | null {
    const value = camera.cameraEntity?.attributes[key];
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function rtspUrlHasCredentials(value: string): boolean {
    try {
        const parsed = new URL(value);
        return Boolean(parsed.username || parsed.password);
    } catch {
        return false;
    }
}

export function isRtspPlaybackStreamSource(value: string): boolean {
    try {
        return new URL(value).protocol.toLowerCase() === "rtsp:";
    } catch {
        return false;
    }
}

export function browserBridgeUrlFromRequestUrl(value: string): string | null {
    try {
        const origin =
            typeof window !== "undefined" && window.location?.origin
                ? window.location.origin
                : "http://localhost";
        const url = new URL(value, origin);
        const apiPathIndex = url.pathname.indexOf("/api/");
        const bridgePath = apiPathIndex > 0 ? url.pathname.slice(0, apiPathIndex) : "";
        return `${url.protocol}//${url.host}${bridgePath.replace(/\/+$/, "")}`;
    } catch {
        return null;
    }
}
