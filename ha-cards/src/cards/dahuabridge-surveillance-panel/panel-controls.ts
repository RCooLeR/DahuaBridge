import {liveSourceSelection, type LiveSourceSelection} from "../../domain/devices";
import {currentCameraEntity} from "../../ha/native-camera";
import {
    availablePlaybackViewportSources,
    cameraImageSrc,
    type CameraViewportSource,
    defaultSelectedStreamProfileKey,
    resolveSelectedCameraStreamProfile,
    resolveStreamViewportSource,
    syncRemoteStreamStyles,
    syncViewportAudioState,
} from "../../components/surveillance-panel-media";
import {
    archiveDefaultTimeframeEndTime,
    buildArchiveTimeframeSnapshotProxyPath,
    signHomeAssistantPath,
} from "./archive/surveillance-panel-archive-seek-model";
import {
    selectedBridgeRecordingPlaybackForCamera as selectBridgeRecordingPlaybackForCamera,
    type SelectedBridgeRecordingPlaybackState,
} from "./archive/surveillance-panel-mp4-model";
import {selectedNativePlaybackForCamera as selectNativePlaybackForCamera} from "./archive/surveillance-panel-native-playback-model";
import {
    DEFAULT_STREAM_VOLUME,
    clampStreamVolume,
    streamVolumePercent,
} from "../../components/surveillance-panel-player-audio-model";
import {postBridgeRequest} from "../../ha/actions";
import {resolveIntercomOfferUrl} from "../../ha/bridge-intercom";
import {
    type CameraViewModel,
    findAuxTarget,
    resolveAuxTargetAction,
    type VtoViewModel,
} from "../../domain/model";
import {openExternalUrl} from "../../utils/browser";
import {redactUrlForLog} from "../../utils/logging";
import {createLocalizer, type Localizer} from "../../localization";
import {
    isValidPlaybackSnapshotRange,
    type SelectedPlaybackState,
} from "./dahuabridge-surveillance-panel.model";
import {SurveillancePanelRecordings} from "./panel-recordings";

/** Snapshots, live source, device actions, audio and media sync scheduling. */
export abstract class SurveillancePanelControls extends SurveillancePanelRecordings {
    protected scheduleRemoteStreamStyleSync(): void {
        if (this._remoteStreamSyncTimer !== null) {
            window.clearTimeout(this._remoteStreamSyncTimer);
        }
        const syncDelays = [0, 50, 150, 400, 1000, 2500, 5000, 10000, 20000, 45000, 90000];
        const runSyncAt = (index: number): void => {
            syncRemoteStreamStyles(this.renderRoot);
            if (index >= syncDelays.length - 1) {
                this._remoteStreamSyncTimer = null;
                return;
            }
            this._remoteStreamSyncTimer = window.setTimeout(
                () => runSyncAt(index + 1),
                syncDelays[index + 1]!,
            );
        };
        this._remoteStreamSyncTimer = window.setTimeout(() => runSyncAt(0), 0);
    }

    protected scheduleViewportAudioSync(): void {
        if (this._viewportAudioSyncTimer !== null) {
            window.clearTimeout(this._viewportAudioSyncTimer);
        }
        const syncDelays = [0, 50, 150, 400, 1000, 2500, 5000, 10000, 20000, 45000, 90000];
        const runSyncAt = (index: number): void => {
            this.syncSelectedCameraViewportAudioState(
                    this._selectedCameraAudioMuted,
                    this._selectedCameraVolume,
            );
            this.syncOverviewCameraViewportAudioState();
            if (index >= syncDelays.length - 1) {
                this._viewportAudioSyncTimer = null;
                return;
            }
            this._viewportAudioSyncTimer = window.setTimeout(
                    () => runSyncAt(index + 1),
                    syncDelays[index + 1]!,
            );
        };
        this._viewportAudioSyncTimer = window.setTimeout(() => runSyncAt(0), 0);
    }

    protected shouldSyncMediaAfterUpdate(
        changedProperties: Map<PropertyKey, unknown>,
    ): boolean {
        if (changedProperties.has("hass") && changedProperties.get("hass") === undefined) {
            return true;
        }
        return [
            "_config",
            "_selection",
            "_selectedCameraStreamProfile",
            "_selectedCameraStreamSource",
            "_selectedPlaybackStreamProfile",
            "_selectedPlaybackStreamSource",
            "_selectedPlayback",
            "_selectedBridgeRecordingPlayback",
            "_selectedNativePlayback",
            "_selectedCameraAudioMuted",
            "_selectedCameraVolume",
            "_overviewCameraAudioMuted",
            "_selectedVtoStreamProfile",
            "_selectedVtoStreamSource",
            "_selectedVtoStreamPlaying",
        ].some((key) => changedProperties.has(key));
    }

    protected async openSnapshot(camera: CameraViewModel): Promise<void> {
        const playbackSnapshotPath = this.resolvePlaybackSnapshotProxyPath(camera);
        const imageUrl = playbackSnapshotPath
            ? await signHomeAssistantPath(this.hass, playbackSnapshotPath)
            : this.resolveLiveSnapshotUrl(camera);
        if (imageUrl) {
            openExternalUrl(imageUrl);
        }
    }

    protected openVtoSnapshot(vto: VtoViewModel): void {
        const imageUrl = this.resolveVtoSnapshotUrl(vto);
        if (imageUrl) {
            openExternalUrl(imageUrl);
        }
    }

    protected hasSnapshot(camera: CameraViewModel): boolean {
        return (
            this.resolvePlaybackSnapshotProxyPath(camera).length > 0 ||
            this.resolveLiveSnapshotUrl(camera).length > 0
        );
    }

    protected hasVtoSnapshot(vto: VtoViewModel): boolean {
        return this.resolveVtoSnapshotUrl(vto).length > 0;
    }

    protected resolvePlaybackSnapshotProxyPath(camera: CameraViewModel): string {
        const entityID = camera.cameraEntity?.entity_id?.trim() ?? "";
        if (!entityID) {
            return "";
        }

        const nativePlayback = selectNativePlaybackForCamera(this._selectedNativePlayback, camera);
        if (nativePlayback) {
            const startTime = new Date(nativePlayback.startTime);
            const endTime = nativePlayback.endTime
                ? new Date(nativePlayback.endTime)
                : archiveDefaultTimeframeEndTime(startTime);
            const seekTime = new Date(nativePlayback.seekTime);
            if (isValidPlaybackSnapshotRange(startTime, endTime, seekTime)) {
                return buildArchiveTimeframeSnapshotProxyPath(
                    entityID,
                    startTime,
                    endTime,
                    seekTime,
                    nativePlayback.profileKey,
                );
            }
        }

        const bridgePlayback = selectBridgeRecordingPlaybackForCamera(
            this._selectedBridgeRecordingPlayback,
            camera,
        );
        const recording = bridgePlayback?.recording ?? null;
        if (!recording) {
            return "";
        }
        const startTime = new Date(recording.sourceStartTime ?? recording.startedAt);
        const endTime = recording.sourceEndTime || recording.endedAt
            ? new Date(recording.sourceEndTime ?? recording.endedAt ?? "")
            : archiveDefaultTimeframeEndTime(startTime);
        if (!isValidPlaybackSnapshotRange(startTime, endTime, startTime)) {
            return "";
        }
        return buildArchiveTimeframeSnapshotProxyPath(
            entityID,
            startTime,
            endTime,
            startTime,
            recording.profile ?? null,
        );
    }

    protected resolveLiveSnapshotUrl(camera: CameraViewModel): string {
        const captureSnapshotUrl =
            typeof camera.captureSnapshotUrl === "string" && camera.captureSnapshotUrl.trim()
                ? camera.captureSnapshotUrl
                : "";
        if (captureSnapshotUrl) {
            return captureSnapshotUrl;
        }

        const directSnapshotUrl =
            typeof camera.snapshotUrl === "string" && camera.snapshotUrl.trim()
                ? camera.snapshotUrl
                : "";
        if (directSnapshotUrl) {
            return directSnapshotUrl;
        }

        const entitySnapshot = cameraImageSrc(camera.cameraEntity, camera.snapshotUrl);
        if (entitySnapshot) {
            return entitySnapshot;
        }

        return camera.stream.onvifSnapshotUrl ?? "";
    }

    protected resolveVtoSnapshotUrl(vto: VtoViewModel): string {
        if (typeof vto.captureSnapshotUrl === "string" && vto.captureSnapshotUrl.trim()) {
            return vto.captureSnapshotUrl;
        }
        if (typeof vto.snapshotUrl === "string" && vto.snapshotUrl.trim()) {
            return vto.snapshotUrl;
        }
        return cameraImageSrc(vto.cameraEntity, vto.snapshotUrl);
    }

    protected async setCameraLiveSource(camera: CameraViewModel, source: LiveSourceSelection): Promise<void> {
        const busyKey = `camera:live-source:${camera.deviceId}`;
        if (!this.hass || !currentCameraEntity(this.hass, camera.cameraEntityId) || this.isBusy(busyKey) || source === liveSourceSelection(camera.stream.liveSource)) {
            return;
        }
        this._busyActions = new Set([...this._busyActions, busyKey]);
        this._errorMessage = "";
        try {
            await this.hass.callService(
                "dahuabridge",
                "set_live_source",
                {source},
                {entity_id: camera.cameraEntityId},
            );
        } catch (error) {
            this._errorMessage = error instanceof Error ? error.message : this.t()("error.liveSourceFailed");
        } finally {
            const nextBusy = new Set(this._busyActions);
            nextBusy.delete(busyKey);
            this._busyActions = nextBusy;
        }
    }

    protected async triggerVtoBridgeRecording(vto: VtoViewModel): Promise<void> {
        const busyKey = "vto:bridge_recording";
        if (this.isBusy(busyKey)) {
            return;
        }

        const targetUrl = vto.bridgeRecordingActive ? vto.recordingStopUrl : vto.recordingStartUrl;
        if (!targetUrl) {
            this._errorMessage = this.t()("error.bridgeMp4VtoUnavailable");
            return;
        }

        const nextBusy = new Set(this._busyActions);
        nextBusy.add(busyKey);
        this._busyActions = nextBusy;
        this._errorMessage = "";

        try {
            this.logMedia("card panel vto bridge recording request", {
                device_id: vto.deviceId,
                active: vto.bridgeRecordingActive,
                url: redactUrlForLog(targetUrl),
            });
            await postBridgeRequest(targetUrl);
            this.logMedia("card panel vto bridge recording request completed", {
                device_id: vto.deviceId,
                active: vto.bridgeRecordingActive,
            });
        } catch (error) {
            this._errorMessage =
                error instanceof Error ? error.message : this.t()("error.vtoBridgeRecordingFailed");
        } finally {
            const reducedBusy = new Set(this._busyActions);
            reducedBusy.delete(busyKey);
            this._busyActions = reducedBusy;
        }
    }

    protected async triggerVtoButtonAction(
        key: string,
        entityId: string,
        fallbackUrl: string | null,
    ): Promise<void> {
        await this._actions.triggerVtoButtonAction(key, entityId, fallbackUrl);
    }

    protected async triggerVtoSwitchAction(
        key: string,
        entityId: string,
        enabled: boolean,
        fallbackUrl: string | null,
        payloadKey: string,
    ): Promise<void> {
        await this._actions.triggerVtoSwitchAction(
            key,
            entityId,
            enabled,
            fallbackUrl,
            payloadKey,
        );
    }

    protected async triggerPtzAction(
        camera: CameraViewModel,
        command: string,
    ): Promise<void> {
        await this._actions.triggerPtzAction(camera, command);
    }

    protected async triggerAuxAction(
        camera: CameraViewModel,
        output: string,
    ): Promise<void> {
        const target = findAuxTarget(camera, output);
        const active = this.isAuxTargetActive(camera, output);
        const nextAction = resolveAuxTargetAction(target, active);
        const succeeded = await this._actions.triggerAuxAction(camera, output, active);
        if (!succeeded || !nextAction || nextAction === "pulse") {
            return;
        }
        this.setAuxTargetOverride(camera, output, nextAction === "start");
    }

    protected async triggerRecordingAction(
        camera: CameraViewModel,
        action: "start" | "stop",
    ): Promise<void> {
        const succeeded = await this._actions.triggerRecordingAction(camera, action);
        if (!succeeded) {
            return;
        }
        this.setRecordingStateOverride(camera.deviceId, action === "start");
        void this.refreshBridgeRecordings();
    }

    protected async toggleSelectedCameraAudio(camera: CameraViewModel): Promise<void> {
        const nextMuted = !this._selectedCameraAudioMuted;
        const previousMuted = this._selectedCameraAudioMuted;
        this._selectedCameraAudioMuted = nextMuted;
        this.requestUpdate("_selectedCameraAudioMuted", previousMuted);
        if (!nextMuted && this._selectedCameraVolume <= 0) {
            const previousVolume = this._selectedCameraVolume;
            this._selectedCameraVolume = DEFAULT_STREAM_VOLUME;
            this.requestUpdate("_selectedCameraVolume", previousVolume);
        }
        this.syncSelectedCameraViewportAudioState(nextMuted, this._selectedCameraVolume);
        this.logMedia("card panel camera audio toggled", {
            device_id: camera.deviceId,
            muted: nextMuted,
            volume: streamVolumePercent(this._selectedCameraVolume),
        });
    }

    protected setSelectedCameraVolume(volume: number): void {
        const nextVolume = clampStreamVolume(volume);
        const previousVolume = this._selectedCameraVolume;
        const nextMuted = nextVolume <= 0 ? true : false;
        const previousMuted = this._selectedCameraAudioMuted;

        this._selectedCameraVolume = nextVolume;
        if (previousVolume !== nextVolume) {
            this.requestUpdate("_selectedCameraVolume", previousVolume);
        }
        this._selectedCameraAudioMuted = nextMuted;
        if (previousMuted !== nextMuted) {
            this.requestUpdate("_selectedCameraAudioMuted", previousMuted);
        }
        this.syncSelectedCameraViewportAudioState(nextMuted, nextVolume);
    }

    protected toggleOverviewCameraAudio(camera: CameraViewModel): void {
        const nextMuted = !this.isOverviewCameraMuted(camera);
        const previousMuted = this._overviewCameraAudioMuted;
        this._overviewCameraAudioMuted = {
            ...this._overviewCameraAudioMuted,
            [camera.deviceId]: nextMuted,
        };
        this.requestUpdate("_overviewCameraAudioMuted", previousMuted);
        this.syncOverviewCameraViewportAudioState(camera.deviceId, nextMuted);
        window.requestAnimationFrame(() => {
            this.syncOverviewCameraViewportAudioState(camera.deviceId, nextMuted);
        });
        this.logMedia("card panel overview camera audio toggled", {
            device_id: camera.deviceId,
            muted: nextMuted,
        });
    }

    protected streamSourceLabel(source: CameraViewportSource, t: Localizer = createLocalizer("en")): string {
        switch (source) {
            case "native":
                return t("source.nativeHa");
            case "dash":
                return t("source.dash");
            case "hls":
                return t("source.hls");
            case "mjpeg":
                return t("source.mjpeg");
        }
    }

    protected canPlaySelectedCameraAudio(
        camera: CameraViewModel,
        selectedPlayback: SelectedPlaybackState | null,
        selectedBridgeRecordingPlayback: SelectedBridgeRecordingPlaybackState | null,
        selectedProfileKey: string | null,
        selectedSource: CameraViewportSource | null,
    ): boolean {
        if (!camera.audioCodec.trim()) {
            return false;
        }

        if (selectedPlayback) {
            if (selectedSource === "native") {
                return this.canUseSelectedPlaybackNativeSource(selectedPlayback, camera);
            }
            if (selectedSource === "hls" || selectedSource === "dash") {
                return availablePlaybackViewportSources(
                    selectedPlayback.session,
                    selectedProfileKey,
                ).includes(selectedSource);
            }
            return false;
        }

        if (selectedBridgeRecordingPlayback?.recording.playbackUrl) {
            return true;
        }

        const profile = resolveSelectedCameraStreamProfile(camera, selectedProfileKey);
        if (!profile) {
            return false;
        }
        switch (selectedSource) {
            case "native":
                return Boolean(camera.cameraEntity);
            case "dash":
                return Boolean(profile.localDashUrl);
            case "hls":
                return Boolean(profile.localHlsUrl);
            default:
                return false;
        }
    }

    protected hasPlayableVtoStream(vto: VtoViewModel): boolean {
        if (!vto.streamAvailable) {
            return false;
        }
        const isSelectedVto =
            this._selection.kind === "vto" && this._selection.deviceId === vto.deviceId;
        const profileKey = isSelectedVto
            ? this._selectedVtoStreamProfile
            : defaultSelectedStreamProfileKey(vto.stream);
        const selectedSource = isSelectedVto ? this._selectedVtoStreamSource : null;
        return (
            resolveStreamViewportSource(
                vto.stream,
                selectedSource,
                profileKey,
                Boolean(vto.cameraEntity),
            ) !== null
        );
    }

    protected syncSelectedCameraViewportAudioState(
        muted: boolean,
        volume = this._selectedCameraVolume,
    ): void {
        syncViewportAudioState(
            this.renderRoot.querySelector("section.main .viewport"),
            muted,
            volume,
        );
    }

    protected isOverviewCameraMuted(camera: CameraViewModel): boolean {
        return this._overviewCameraAudioMuted[camera.deviceId] ?? true;
    }

    protected syncOverviewCameraViewportAudioState(
        deviceID?: string,
        muted?: boolean,
    ): void {
        const tiles = this.renderRoot.querySelectorAll<HTMLElement>("article.camera-tile[data-device-id]");
        for (const tile of tiles) {
            const currentDeviceID = tile.dataset.deviceId ?? "";
            if (deviceID && currentDeviceID !== deviceID) {
                continue;
            }
            syncViewportAudioState(
                tile.querySelector(".tile-media"),
                muted ?? (this._overviewCameraAudioMuted[currentDeviceID] ?? true),
                DEFAULT_STREAM_VOLUME,
            );
        }
    }

    protected hasAvailableVtoIntercom(vto: VtoViewModel): boolean {
        return resolveIntercomOfferUrl(vto.stream) !== null;
    }

    protected selectedVtoMicrophoneBadgeTone(): string {
        if (this._selectedVtoMicrophoneState.phase === "error") {
            return "critical";
        }
        if (this._selectedVtoMicrophoneState.enabled) {
            return this._selectedVtoMicrophoneState.phase === "connected" ? "success" : "warning";
        }
        return "info";
    }

    protected toggleOverviewVtoStream(vto: VtoViewModel): void {
        const isCurrentTile =
            this._selection.kind === "vto" && this._selection.deviceId === vto.deviceId;
        const shouldPlay = !(isCurrentTile && this._selectedVtoStreamPlaying);

        this.selectVto(vto);
        this._selectedVtoStreamPlaying = shouldPlay;
        this.logMedia("card panel vto stream toggled", {
            device_id: vto.deviceId,
            playing: shouldPlay,
        });
        if (this._selectedVtoStreamProfile === null) {
            this._selectedVtoStreamProfile = defaultSelectedStreamProfileKey(vto.stream);
        }
        if (this._selectedVtoStreamSource === null) {
            this._selectedVtoStreamSource = resolveStreamViewportSource(
                vto.stream,
                null,
                this._selectedVtoStreamProfile,
                Boolean(vto.cameraEntity),
            );
        }
    }

    protected maybeStartSelectedVtoVideo(
        changedProperties: Map<PropertyKey, unknown>,
    ): void {
        if (
            !this._selectedVtoStreamPlaying ||
            this._selection.kind !== "vto" ||
            (!changedProperties.has("_selectedVtoStreamPlaying") &&
                !changedProperties.has("_selection"))
        ) {
            return;
        }

        window.requestAnimationFrame(() => {
            const video = this.renderRoot.querySelector<HTMLVideoElement>("video.vto-live-stream");
            if (!video) {
                return;
            }
            void video.play().catch(() => undefined);
        });
    }
}
