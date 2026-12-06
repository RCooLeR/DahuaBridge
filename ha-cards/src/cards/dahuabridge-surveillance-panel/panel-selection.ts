import type {PlaybackOperation} from "./playback-lifecycle";
import {currentCameraEntity} from "../../ha/native-camera";
import {
    type CameraViewportSource,
    defaultSelectedStreamProfileKey,
    resolveSelectedCameraStreamProfile,
} from "../../components/surveillance-panel-media";
import {resolveIntercomOfferUrl} from "../../ha/bridge-intercom";
import {
    type CameraViewModel,
    findAuxTarget,
    type NvrViewModel,
    type PanelSelection,
    type VtoViewModel,
} from "../../domain/model";
import {redactUrlForLog} from "../../utils/logging";
import {
    type DetailTab,
    selectCameraState,
    selectNvrState,
    selectOverviewState,
    selectVtoState,
} from "./surveillance-panel-state";
import {
    ACTION_STATE_OVERRIDE_TTL_MS,
    type TimedActionStateOverride,
} from "./dahuabridge-surveillance-panel.model";
import {SurveillancePanelArchiveLists} from "./panel-archive-lists";

/** Selection transitions, pending playback operations, native source services, VTO microphone and timed state overrides. */
export abstract class SurveillancePanelSelection extends SurveillancePanelArchiveLists {
    protected resetSharedSelectionViewState(options: { preserveArchive?: boolean } = {}): void {
        this.cancelPendingPlayback();
        this.resetEventFilters();
        if (!options.preserveArchive) {
            this.resetArchiveEventFilter();
            this._archivePage = 0;
            this.clearArchiveListState();
        }
        this._mp4Page = 0;
        this._selectedCameraAudioMuted = true;
        this._selectedPlaybackStreamProfile = null;
        this._selectedPlaybackStreamSource = null;
        this._selectedPlayback = null;
        this._selectedBridgeRecordingPlayback = null;
        void this.clearCameraNativePlaybackSource(this._selectedNativePlayback?.cameraEntityId ?? null);
        this._selectedNativePlayback = null;
    }

    protected clearCameraSelectionState(): void {
        this._selectedCameraStreamProfile = null;
        this._selectedCameraStreamSource = null;
    }

    protected clearVtoSelectionState(): void {
        this._selectedVtoStreamProfile = null;
        this._selectedVtoStreamSource = null;
        this._selectedVtoStreamPlaying = false;
    }

    protected applySelectionTransition(
        nextState: {
            selection: PanelSelection;
            detailTab: DetailTab;
            ptzAdjusting: boolean;
            eventHistoryPage: number;
        },
        options: {
            openInspector?: boolean;
            nvrArchiveChannelNumber?: number | null;
            cameraProfile?: string | null;
            cameraSource?: CameraViewportSource | null;
            vtoProfile?: string | null;
            vtoSource?: CameraViewportSource | null;
            vtoPlaying?: boolean;
        } = {},
    ): void {
        this._selection = nextState.selection;
        this._detailTab = nextState.detailTab;
        this._ptzAdjusting = nextState.ptzAdjusting;
        this._eventHistoryPage = nextState.eventHistoryPage;
        this._inspectorOpen = options.openInspector ?? this._inspectorOpen;
        this._nvrArchiveChannelNumber = options.nvrArchiveChannelNumber ?? null;
        this._selectedCameraStreamProfile = options.cameraProfile ?? null;
        this._selectedCameraStreamSource = options.cameraSource ?? null;
        this._selectedVtoStreamProfile = options.vtoProfile ?? null;
        this._selectedVtoStreamSource = options.vtoSource ?? null;
        this._selectedVtoStreamPlaying = options.vtoPlaying ?? false;
        void this.stopSelectedVtoMicrophone();
    }

    protected selectOverview(): void {
        const previousSelection = this._selection;
        const nextState = selectOverviewState();
        this.resetSharedSelectionViewState();
        this.clearCameraSelectionState();
        this.clearVtoSelectionState();
        this.applySelectionTransition(nextState);
        this.requestUpdate("_selection", previousSelection);
    }

    protected selectCamera(camera: CameraViewModel): void {
        const previousSelection = this._selection;
        const nextState = selectCameraState(camera);
        const cameraProfile =
            defaultSelectedStreamProfileKey(camera.stream) ??
            resolveSelectedCameraStreamProfile(camera, null)?.key ??
            null;
        this.resetSharedSelectionViewState();
        this.clearVtoSelectionState();
        this.applySelectionTransition(nextState, {
            openInspector: true,
            cameraProfile,
        });
        this.requestUpdate("_selection", previousSelection);
    }

    protected selectNvr(nvr: NvrViewModel): void {
        const previousSelection = this._selection;
        const nextState = selectNvrState(nvr);
        const nvrArchiveChannelNumber = nvr.rooms
            .flatMap((room) => room.channels)
            .find((channel) => channel.archive?.chunksUrl && channel.archive.channel !== null)
            ?.archive?.channel ?? null;
        this.resetSharedSelectionViewState();
        this.clearCameraSelectionState();
        this.clearVtoSelectionState();
        this.applySelectionTransition(nextState, {
            openInspector: true,
            nvrArchiveChannelNumber,
        });
        this.requestUpdate("_selection", previousSelection);
    }

    protected selectVto(vto: VtoViewModel): void {
        const previousSelection = this._selection;
        const nextState = selectVtoState(vto);
        const vtoProfile = defaultSelectedStreamProfileKey(vto.stream);
        this.resetSharedSelectionViewState();
        this.clearCameraSelectionState();
        this.applySelectionTransition(nextState, {
            openInspector: true,
            vtoProfile,
        });
        this.requestUpdate("_selection", previousSelection);
    }

    protected beginPlaybackOperation(busyKey: string | null = null): PlaybackOperation {
        // Another preview supersedes playback, but independent downloads may finish.
        this.cancelPendingPlayback(false);
        this._pendingPlaybackBusyKey = busyKey;
        return this._playbackLifecycle.begin();
    }

    protected finishPlaybackOperation(operation: PlaybackOperation): void {
        if (!operation.isCurrent()) return;
        if (this._pendingPlaybackBusyKey) {
            const busy = new Set(this._busyActions);
            busy.delete(this._pendingPlaybackBusyKey);
            this._busyActions = busy;
        }
        this._pendingPlaybackBusyKey = null;
        this._pendingNativeEntityId = null;
    }

    protected cancelPendingPlayback(includeDownloads = true): void {
        this._playbackLifecycle.cancel();
        const busy = new Set(this._busyActions);
        if (this._pendingPlaybackBusyKey) busy.delete(this._pendingPlaybackBusyKey);
        this._pendingPlaybackBusyKey = null;
        if (this._pendingNativeEntityId) {
            void this.clearCameraNativePlaybackSource(this._pendingNativeEntityId);
            this._pendingNativeEntityId = null;
        }
        if (includeDownloads) {
            for (const [key, lifecycle] of this._downloadLifecycles) {
                lifecycle.cancel();
                busy.delete(key);
            }
            this._downloadLifecycles.clear();
        }
        this._busyActions = busy;
    }

    protected async queueNativeService(entityId: string, action: () => Promise<void>): Promise<void> {
        // Legacy HA source mutations cannot be aborted: preserve set → clear → set
        // ordering per entity even when the user changes selection mid-request.
        const previous = this._nativeServiceQueues.get(entityId) ?? Promise.resolve();
        const pending = previous.catch(() => undefined).then(action);
        this._nativeServiceQueues.set(entityId, pending);
        try {
            await pending;
        } finally {
            if (this._nativeServiceQueues.get(entityId) === pending) this._nativeServiceQueues.delete(entityId);
        }
    }

    protected async setCameraNativePlaybackSource(
        camera: CameraViewModel,
        streamSource: string,
        operation: PlaybackOperation,
    ): Promise<boolean> {
        const entityId = camera.cameraEntity?.entity_id?.trim() || camera.cameraEntityId.trim();
        if (!this.hass || !currentCameraEntity(this.hass, entityId)) {
            this._errorMessage = this.t()("error.historicalUrlUnavailable");
            return false;
        }
        this._pendingNativeEntityId = entityId;
        try {
            await this.queueNativeService(entityId, async () => {
                if (!operation.isCurrent()) return;
                await this.hass!.callService(
                    "dahuabridge",
                    "set_native_playback_source",
                    {stream_source: streamSource},
                    {entity_id: entityId},
                );
            });
            return operation.isCurrent();
        } catch (error) {
            if (!operation.isCurrent()) return false;
            this._errorMessage =
                error instanceof Error ? error.message : this.t()("error.historicalUrlUnavailable");
            this.logMedia("card panel native playback source service failed", {
                device_id: camera.deviceId,
                entity_id: entityId,
                stream_source: redactUrlForLog(streamSource),
                error: error instanceof Error ? error.message : String(error),
            });
            return false;
        }
    }

    protected async clearCameraNativePlaybackSource(entityId: string | null): Promise<void> {
        const normalizedEntityId = entityId?.trim() ?? "";
        if (!this.hass || !currentCameraEntity(this.hass, normalizedEntityId)) {
            return;
        }

        try {
            await this.queueNativeService(normalizedEntityId, () => this.hass!.callService(
                "dahuabridge",
                "clear_native_playback_source",
                {},
                {entity_id: normalizedEntityId},
            ));
        } catch (error) {
            this.logMedia("card panel native playback source clear failed", {
                entity_id: normalizedEntityId,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    protected async startSelectedVtoMicrophone(vto: VtoViewModel): Promise<void> {
        const offerUrl = resolveIntercomOfferUrl(vto.stream);
        if (!offerUrl) {
            this._errorMessage = this.t()("error.intercomOfferUnavailable");
            return;
        }

        this.logMedia("card panel vto microphone enable", {
            device_id: vto.deviceId,
            offer_url: redactUrlForLog(offerUrl),
        });
        await this._intercomSession.enable(offerUrl);
    }

    protected async stopSelectedVtoMicrophone(): Promise<void> {
        const snapshot = this._intercomSession.currentSnapshot();
        if (!snapshot.enabled && snapshot.phase === "idle") {
            return;
        }

        this.logMedia("card panel vto microphone disable");
        await this._intercomSession.disable();
    }

    protected auxTargetStateKey(camera: CameraViewModel, output: string): string {
        return `${camera.deviceId}:${output}`;
    }

    protected resolveTimedOverride(
        current: Map<string, TimedActionStateOverride>,
        stateKey: string,
        propertyKey: "_auxStateOverrides" | "_recordingStateOverrides",
    ): boolean | null {
        const entry = current.get(stateKey);
        if (!entry) {
            return null;
        }
        if (entry.expiresAt > Date.now()) {
            return entry.active;
        }

        const next = new Map(current);
        next.delete(stateKey);
        if (propertyKey === "_auxStateOverrides") {
            this._auxStateOverrides = next;
        } else {
            this._recordingStateOverrides = next;
        }
        this.requestUpdate(propertyKey, current);
        return null;
    }

    protected setTimedOverride(
        current: Map<string, TimedActionStateOverride>,
        stateKey: string,
        active: boolean,
        propertyKey: "_auxStateOverrides" | "_recordingStateOverrides",
    ): void {
        const next = new Map(current);
        next.set(stateKey, {
            active,
            expiresAt: Date.now() + ACTION_STATE_OVERRIDE_TTL_MS,
        });
        if (propertyKey === "_auxStateOverrides") {
            this._auxStateOverrides = next;
        } else {
            this._recordingStateOverrides = next;
        }
        this.requestUpdate(propertyKey, current);
    }

    protected isAuxTargetActive(camera: CameraViewModel, output: string): boolean {
        const target = findAuxTarget(camera, output);
        const override = this.resolveTimedOverride(
            this._auxStateOverrides,
            this.auxTargetStateKey(camera, output),
            "_auxStateOverrides",
        );
        if (override !== null) {
            return override;
        }
        return target?.active === true;
    }

    protected setAuxTargetOverride(
        camera: CameraViewModel,
        output: string,
        active: boolean,
    ): void {
        this.setTimedOverride(
            this._auxStateOverrides,
            this.auxTargetStateKey(camera, output),
            active,
            "_auxStateOverrides",
        );
    }

    protected isBridgeRecordingActive(camera: CameraViewModel): boolean {
        const override = this.resolveTimedOverride(
            this._recordingStateOverrides,
            camera.deviceId,
            "_recordingStateOverrides",
        );
        if (override !== null) {
            return override;
        }
        return camera.bridgeRecordingActive;
    }

    protected setRecordingStateOverride(deviceId: string, active: boolean): void {
        this.setTimedOverride(
            this._recordingStateOverrides,
            deviceId,
            active,
            "_recordingStateOverrides",
        );
    }
}
