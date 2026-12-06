import type {PlaybackOperation} from "./playback-lifecycle";
import {
    availablePlaybackViewportSources,
    buildRtspPlaybackUrl,
    type CameraViewportSource,
    defaultSelectedStreamProfileKey,
    preservePlaybackViewportSourceSelection,
} from "../../components/surveillance-panel-media";
import {
    archiveDefaultTimeframeEndTime,
    secondsSinceLocalMidnight,
    toDateInputValue,
} from "./archive/surveillance-panel-archive-seek-model";
import {
    archivePlaybackStreamCandidates,
    createSelectedNativePlaybackState,
    nativePlaybackMatchesRecording,
    resolveMainArchivePlaybackProfile,
} from "./archive/surveillance-panel-native-playback-model";
import type {
    BridgeRecordingClipModel,
    NvrPlaybackSessionModel,
    NvrPlaybackSessionRequestModel,
    NvrArchiveExportClipModel,
    NvrArchiveRecordingModel,
    NvrArchiveSearchResultModel,
} from "../../domain/archive";
import { createPlaybackSessionRequest } from "../../domain/archive";
import {createPlaybackSession} from "../../ha/bridge-playback";
import { buildBridgeEndpointUrl } from "../../ha/bridge-url";
import {
    type CameraViewModel,
    displayCameraLabel,
    type PanelModel,
} from "../../domain/model";
import {redactUrlForLog} from "../../utils/logging";
import {selectCameraState} from "./surveillance-panel-state";
import {
    type SelectedPlaybackState,
    stringCameraEntityAttribute,
    rtspUrlHasCredentials,
    browserBridgeUrlFromRequestUrl,
} from "./dahuabridge-surveillance-panel.model";
import {SurveillancePanelSelection} from "./panel-selection";

/** Selected archive playback: bridge sessions, native RTSP playback, stopping and recording list patches. */
export abstract class SurveillancePanelPlayback extends SurveillancePanelSelection {
    protected selectedPlaybackForCamera(camera: CameraViewModel): SelectedPlaybackState | null {
        if (!this._selectedPlayback) {
            return null;
        }
        return this._selectedPlayback.sourceDeviceId === camera.deviceId ? this._selectedPlayback : null;
    }

    protected availableSelectedPlaybackViewportSources(
        playback: SelectedPlaybackState,
        camera: CameraViewModel,
        selectedProfileKey: string | null,
    ): CameraViewportSource[] {
        const bridgeSources = availablePlaybackViewportSources(playback.session, selectedProfileKey);
        return this.canUseSelectedPlaybackNativeSource(playback, camera)
            ? ["native", ...bridgeSources]
            : bridgeSources;
    }

    protected resolveSelectedPlaybackViewportSource(
        playback: SelectedPlaybackState,
        camera: CameraViewModel,
        selectedSource: CameraViewportSource | null,
        selectedProfileKey: string | null,
    ): CameraViewportSource | null {
        const availableSources = this.availableSelectedPlaybackViewportSources(
            playback,
            camera,
            selectedProfileKey,
        );
        if (selectedSource && availableSources.includes(selectedSource)) {
            return selectedSource;
        }
        return availableSources[0] ?? null;
    }

    protected resolveInitialSelectedPlaybackViewportSource(
        playback: SelectedPlaybackState,
        camera: CameraViewModel,
        selectedProfileKey: string | null,
        previousSource: CameraViewportSource | null,
    ): CameraViewportSource | null {
        const availableSources = this.availableSelectedPlaybackViewportSources(
            playback,
            camera,
            selectedProfileKey,
        );
        if (availableSources.includes("native")) {
            return "native";
        }
        if (availableSources.includes("hls")) {
            return "hls";
        }
        if (availableSources.includes("dash")) {
            return "dash";
        }
        if (previousSource && availableSources.includes(previousSource)) {
            return previousSource;
        }
        return availableSources[0] ?? null;
    }

    protected canUseSelectedPlaybackNativeSource(
        playback: SelectedPlaybackState,
        camera: CameraViewModel,
    ): boolean {
        return Boolean(camera.cameraEntity && playback.nativeStreamSource?.trim());
    }

    protected playbackBusyKey(recording: {
        id?: string | null;
        channel: number;
        startTime: string;
        endTime: string
    }): string {
        if (recording.id) {
            return `playback:${recording.id}`;
        }
        return `playback:${recording.channel}:${recording.startTime}:${recording.endTime}`;
    }

    protected archiveDownloadBusyKey(recording: {
        id?: string | null;
        channel: number;
        startTime: string;
        endTime: string
    }): string {
        if (recording.id) {
            return `archive-download:${recording.id}`;
        }
        return `archive-download:${recording.channel}:${recording.startTime}:${recording.endTime}`;
    }

    protected activateArchiveSourceForPlayback(archiveSource: CameraViewModel): void {
        const previousSelection = this._selection;
        const nextState = selectCameraState(archiveSource);
        const detailTab =
            this._detailTab === "events" || this._detailTab === "recordings"
                ? this._detailTab
                : nextState.detailTab;
        const cameraProfile =
            this._selectedCameraStreamProfile ??
            defaultSelectedStreamProfileKey(archiveSource.stream) ??
            null;
        this.resetSharedSelectionViewState();
        this.clearVtoSelectionState();
        this.applySelectionTransition(
            {
                ...nextState,
                detailTab,
            },
            {
                openInspector: true,
                cameraProfile,
                cameraSource: "native",
            },
        );
        this.requestUpdate("_selection", previousSelection);
    }

    protected stopSelectedPlayback(): void {
        this.cancelPendingPlayback();
        if (this._selectedPlayback) {
            this.logMedia("card panel playback session cleared", {
                device_id: this._selectedPlayback.sourceDeviceId,
                session_id: this._selectedPlayback.session.id,
            });
        }
        const previousPlayback = this._selectedPlayback;
        this._selectedPlayback = null;
        this._selectedPlaybackStreamProfile = null;
        this._selectedPlaybackStreamSource = null;
        this.requestUpdate("_selectedPlayback", previousPlayback);
    }

    protected stopSelectedBridgeRecordingPlayback(): void {
        this.cancelPendingPlayback();
        if (this._selectedBridgeRecordingPlayback) {
            this.logMedia("card panel bridge recording playback cleared", {
                recording_id: this._selectedBridgeRecordingPlayback.recording.id,
            });
        }
        const previousPlayback = this._selectedBridgeRecordingPlayback;
        this._selectedBridgeRecordingPlayback = null;
        this.requestUpdate("_selectedBridgeRecordingPlayback", previousPlayback);
    }

    protected stopSelectedNativePlayback(): void {
        this.cancelPendingPlayback();
        if (this._selectedNativePlayback) {
            this.logMedia("card panel native playback cleared", {
                device_id: this._selectedNativePlayback.sourceDeviceId,
                seek_time: this._selectedNativePlayback.seekTime,
            });
        }
        const previousPlayback = this._selectedNativePlayback;
        this._selectedNativePlayback = null;
        this.requestUpdate("_selectedNativePlayback", previousPlayback);
        void this.clearCameraNativePlaybackSource(previousPlayback?.cameraEntityId ?? null);
    }

    protected isPlaybackActive(recording: NvrArchiveRecordingModel): boolean {
        if (
            this._selectedPlayback?.recording &&
            this.isSameArchiveRecording(this._selectedPlayback.recording, recording)
        ) {
            return true;
        }
        if (nativePlaybackMatchesRecording(this._selectedNativePlayback, recording)) {
            return true;
        }
        return Boolean(
            recording.assetClipId &&
            this._selectedBridgeRecordingPlayback?.recording.id === recording.assetClipId,
        );
    }

    protected isBridgeRecordingPlaybackActive(recording: BridgeRecordingClipModel): boolean {
        return this._selectedBridgeRecordingPlayback?.recording.id === recording.id;
    }

    protected patchArchiveRecordingExportClip(
        recording: NvrArchiveRecordingModel,
        clip: NvrArchiveExportClipModel,
    ): void {
        this._smdIvsRecordings = this.patchArchiveRecordingList(
            this._smdIvsRecordings,
            recording,
            clip,
        );
        this._chunkRecordings = this.patchArchiveRecordingList(
            this._chunkRecordings,
            recording,
            clip,
        );
    }

    protected patchArchiveRecordingList(
        recordings: NvrArchiveSearchResultModel | null,
        recording: NvrArchiveRecordingModel,
        clip: NvrArchiveExportClipModel,
    ): NvrArchiveSearchResultModel | null {
        if (!recordings) {
            return null;
        }

        return {
            ...recordings,
            items: recordings.items.map((item) =>
                this.isSameArchiveRecording(item, recording)
                    ? {
                        ...item,
                        assetClipId: clip.id,
                        assetStatus: clip.status,
                        assetPlaybackUrl: clip.playbackUrl,
                        assetDownloadUrl: clip.downloadUrl,
                    }
                    : item,
            ),
        };
    }

    protected playIndexedArchiveRecording(
        model: PanelModel,
        recording: NvrArchiveRecordingModel,
        sourceDeviceId: string | null,
        rootDeviceId: string | null,
    ): void {
        if (!recording.assetPlaybackUrl || !recording.assetClipId) {
            return;
        }
        this.beginPlaybackOperation();
        const archiveSource = this.resolveArchiveSource(model);
        const recordingName = archiveSource
            ? displayCameraLabel(archiveSource)
            : `Archive Channel ${recording.channel}`;
        this._selectedPlayback = null;
        this._selectedPlaybackStreamProfile = null;
        this._selectedPlaybackStreamSource = null;
        void this.clearCameraNativePlaybackSource(this._selectedNativePlayback?.cameraEntityId ?? null);
        this._selectedNativePlayback = null;
        this._selectedBridgeRecordingPlayback = {
            sourceDeviceId: sourceDeviceId ?? "",
            recording: {
                id: recording.assetClipId,
                streamId: recording.assetClipId,
                rootDeviceId,
                sourceDeviceId,
                deviceKind: "nvr_channel",
                name: recordingName,
                channel: recording.channel,
                profile: "stable",
                status: recording.assetStatus ?? "completed",
                startedAt: recording.startTime,
                endedAt: null,
                sourceStartTime: recording.startTime,
                sourceEndTime: recording.endTime,
                durationMs: null,
                bytes: null,
                fileName: null,
                playbackUrl: recording.assetPlaybackUrl ?? null,
                downloadUrl: recording.assetDownloadUrl ?? null,
                error: recording.assetError ?? null,
            },
        };
        this._selectedCameraAudioMuted = true;
        this.logMedia("card panel indexed archive playback selected", {
            ...this.archiveRecordingLogContext(recording),
            clip_id: recording.assetClipId,
            playback_url: redactUrlForLog(recording.assetPlaybackUrl),
        });
    }

    protected async startBridgeArchivePlaybackSession(
        camera: CameraViewModel,
        request: NvrPlaybackSessionRequestModel,
        recording: NvrArchiveRecordingModel | null,
        nativeStreamSource: string | null,
        logContext: Record<string, unknown>,
        operation: PlaybackOperation,
    ): Promise<boolean> {
        const playbackUrl = this.playbackSessionsUrlForCamera(camera);
        if (!playbackUrl) {
            return false;
        }

        try {
            const session = await createPlaybackSession(
                playbackUrl,
                request,
                this.browserBridgeUrlForPlayback(camera, playbackUrl),
                operation.signal,
            );
            if (!operation.isCurrent()) return false;
            const selectedProfileKey = this.resolvePlaybackSessionProfileKey(session);
            const nextPlayback: SelectedPlaybackState = {
                sourceDeviceId: camera.deviceId,
                recording,
                session,
                nativeStreamSource,
            };
            const selectedSource =
                preservePlaybackViewportSourceSelection(
                    session,
                    selectedProfileKey,
                    this._selectedPlaybackStreamSource,
                ) ??
                this.resolveInitialSelectedPlaybackViewportSource(
                    nextPlayback,
                    camera,
                    selectedProfileKey,
                    this._selectedPlaybackStreamSource,
                );
            if (!selectedSource) {
                this.logMedia("card panel playback session has no playable sources", {
                    ...logContext,
                    device_id: camera.deviceId,
                    session_id: session.id,
                });
                return false;
            }

            this._selectedPlaybackStreamProfile = selectedProfileKey;
            this._selectedPlaybackStreamSource = selectedSource;
            this._selectedPlayback = nextPlayback;
            this._selectedBridgeRecordingPlayback = null;
            void this.clearCameraNativePlaybackSource(this._selectedNativePlayback?.cameraEntityId ?? null);
            this._selectedNativePlayback = null;
            this._selectedCameraAudioMuted = true;
            this._errorMessage = "";
            this.logMedia("card panel playback session selected", {
                ...logContext,
                device_id: camera.deviceId,
                session_id: session.id,
                profile_key: selectedProfileKey,
                source: selectedSource,
                native_stream_source: nativeStreamSource ? redactUrlForLog(nativeStreamSource) : null,
            });
            return true;
        } catch (error) {
            if (!operation.isCurrent()) return false;
            this.logMedia("card panel playback session failed", {
                ...logContext,
                device_id: camera.deviceId,
                playback_url: redactUrlForLog(playbackUrl),
                error: error instanceof Error ? error.message : String(error),
            });
            return false;
        }
    }

    protected resolvePlaybackSessionProfileKey(session: NvrPlaybackSessionModel): string | null {
        if (
            this._selectedPlaybackStreamProfile &&
            session.profiles[this._selectedPlaybackStreamProfile]
        ) {
            return this._selectedPlaybackStreamProfile;
        }
        if (session.recommendedProfile && session.profiles[session.recommendedProfile]) {
            return session.recommendedProfile;
        }
        return Object.keys(session.profiles)[0] ?? null;
    }

    protected playbackSessionsUrlForCamera(camera: CameraViewModel): string | null {
        const attributeUrl = stringCameraEntityAttribute(camera, "bridge_playback_sessions_url");
        if (attributeUrl) {
            return attributeUrl;
        }
        if (!camera.bridgeBaseUrl || !camera.rootDeviceId.trim()) {
            return null;
        }
        return buildBridgeEndpointUrl(
            camera.bridgeBaseUrl,
            `/api/v1/nvr/${encodeURIComponent(camera.rootDeviceId)}/playback/sessions`,
        );
    }

    protected browserBridgeUrlForPlayback(camera: CameraViewModel, playbackUrl: string): string | null {
        return camera.bridgeBaseUrl ?? browserBridgeUrlFromRequestUrl(playbackUrl);
    }

    protected buildNativeArchivePlaybackSource(
        camera: CameraViewModel,
        seekTime: Date,
        endTime: Date | null,
        selectedProfileKey: string | null,
        recording?: NvrArchiveRecordingModel,
    ): string | null {
        const profile = resolveMainArchivePlaybackProfile(camera, selectedProfileKey);
        const candidates = archivePlaybackStreamCandidates(camera, profile, recording);
        let firstPlaybackUrl: string | null = null;
        for (const streamUrl of candidates) {
            const playbackUrl = buildRtspPlaybackUrl({
                streamUrl,
                channel: camera.channelNumber,
                subtype: profile?.subtype ?? null,
                seekTime: seekTime.toISOString(),
                endTime: endTime ? endTime.toISOString() : null,
            });
            if (playbackUrl) {
                if (rtspUrlHasCredentials(playbackUrl)) {
                    return playbackUrl;
                }
                firstPlaybackUrl ??= playbackUrl;
            }
        }
        return firstPlaybackUrl;
    }

    protected async startBridgeArchivePlayback(
        camera: CameraViewModel,
        startTime: Date,
        endTime: Date,
        recording?: NvrArchiveRecordingModel,
    ): Promise<boolean> {
        const channel = recording?.channel ?? camera.archive?.channel ?? camera.channelNumber;
        if (channel === null || !Number.isFinite(channel)) {
            this._errorMessage = this.t()("error.historicalUrlUnavailable");
            return false;
        }
        const operation = this.beginPlaybackOperation();
        const started = await this.startBridgeArchivePlaybackSession(
            camera,
            createPlaybackSessionRequest(
                channel,
                startTime.toISOString(),
                endTime.toISOString(),
                startTime.toISOString(),
                recording?.filePath,
                recording?.source,
                recording?.type,
                recording?.videoStream,
            ),
            recording ?? null,
            null,
            {playback_mode: "bridge", channel},
            operation,
        );
        if (!operation.isCurrent()) return false;
        if (!started) {
            this._errorMessage = this.t()("error.historicalUrlUnavailable");
            return false;
        }
        this.suppressNextArchiveRefresh();
        this._archiveDate = toDateInputValue(startTime);
        this._archiveSeekSecond = secondsSinceLocalMidnight(startTime);
        this._archivePage = 0;
        this._mp4Page = 0;
        return true;
    }

    protected async startNativeArchivePlayback(
        camera: CameraViewModel,
        seekTime: Date,
    ): Promise<boolean> {
        const endTime = archiveDefaultTimeframeEndTime(seekTime);
        const selectedProfile = resolveMainArchivePlaybackProfile(
            camera,
            this._selectedCameraStreamProfile,
        );
        const nativeStreamSource = this.buildNativeArchivePlaybackSource(
            camera,
            seekTime,
            null,
            selectedProfile?.key ?? null,
        );
        const previousNativeEntityId = this._selectedNativePlayback?.cameraEntityId ?? null;
        const nextNativeEntityId =
            camera.cameraEntity?.entity_id?.trim() || camera.cameraEntityId.trim() || null;
        if (!nativeStreamSource) {
            return this.startBridgeArchivePlayback(camera, seekTime, endTime);
        }
        const operation = this.beginPlaybackOperation();
        if (!await this.setCameraNativePlaybackSource(camera, nativeStreamSource, operation)) {
            if (!operation.isCurrent()) return false;
            await this.clearCameraNativePlaybackSource(previousNativeEntityId);
            return false;
        }
        if (previousNativeEntityId && previousNativeEntityId !== nextNativeEntityId) {
            await this.clearCameraNativePlaybackSource(previousNativeEntityId);
        }
        if (!operation.isCurrent()) return false;
        this.finishPlaybackOperation(operation);
        this._selectedPlayback = null;
        this._selectedPlaybackStreamProfile = null;
        this._selectedPlaybackStreamSource = null;
        this._selectedBridgeRecordingPlayback = null;
        this._selectedNativePlayback = createSelectedNativePlaybackState(
            camera,
            nativeStreamSource,
            seekTime,
            endTime,
            seekTime,
            selectedProfile?.key ?? null,
        );
        this.suppressNextArchiveRefresh();
        this._archiveDate = toDateInputValue(seekTime);
        this._archiveSeekSecond = secondsSinceLocalMidnight(seekTime);
        this._archivePage = 0;
        this._mp4Page = 0;
        this._selectedCameraAudioMuted = true;
        this._errorMessage = "";
        this.logMedia("card panel native archive playback selected", {
            device_id: camera.deviceId,
            channel: camera.channelNumber,
            seek_time: seekTime.toISOString(),
            stream_source: redactUrlForLog(nativeStreamSource),
            playback_mode: "native_rtsp",
        });
        return true;
    }

    protected async startNativeArchiveEventPlayback(
        camera: CameraViewModel,
        recording: NvrArchiveRecordingModel,
    ): Promise<boolean> {
        const startTime = new Date(recording.startTime);
        const endTime = new Date(recording.endTime);
        if (
            Number.isNaN(startTime.getTime()) ||
            Number.isNaN(endTime.getTime()) ||
            endTime <= startTime
        ) {
            this._errorMessage = this.t()("error.historicalEventInvalid");
            return false;
        }

        const selectedProfile = resolveMainArchivePlaybackProfile(
            camera,
            this._selectedCameraStreamProfile,
        );
        const nativeStreamSource = this.buildNativeArchivePlaybackSource(
            camera,
            startTime,
            null,
            selectedProfile?.key ?? null,
            recording,
        );
        const previousNativeEntityId = this._selectedNativePlayback?.cameraEntityId ?? null;
        const nextNativeEntityId =
            camera.cameraEntity?.entity_id?.trim() || camera.cameraEntityId.trim() || null;
        if (!nativeStreamSource) {
            return this.startBridgeArchivePlayback(camera, startTime, endTime, recording);
        }
        const operation = this.beginPlaybackOperation();
        if (!await this.setCameraNativePlaybackSource(camera, nativeStreamSource, operation)) {
            if (!operation.isCurrent()) return false;
            await this.clearCameraNativePlaybackSource(previousNativeEntityId);
            return false;
        }
        if (previousNativeEntityId && previousNativeEntityId !== nextNativeEntityId) {
            await this.clearCameraNativePlaybackSource(previousNativeEntityId);
        }
        if (!operation.isCurrent()) return false;
        this.finishPlaybackOperation(operation);
        this._selectedPlayback = null;
        this._selectedPlaybackStreamProfile = null;
        this._selectedPlaybackStreamSource = null;
        this._selectedBridgeRecordingPlayback = null;
        this._selectedNativePlayback = createSelectedNativePlaybackState(
            camera,
            nativeStreamSource,
            recording.startTime,
            recording.endTime,
            recording.startTime,
            selectedProfile?.key ?? null,
        );
        this.suppressNextArchiveRefresh();
        this._archiveDate = toDateInputValue(startTime);
        this._archiveSeekSecond = secondsSinceLocalMidnight(startTime);
        this._selectedCameraAudioMuted = true;
        this._errorMessage = "";
        this.logMedia("card panel native event playback selected", {
            ...this.archiveRecordingLogContext(recording),
            device_id: camera.deviceId,
            stream_url: redactUrlForLog(nativeStreamSource),
            playback_mode: "native_rtsp",
            profile_key: selectedProfile?.key ?? null,
        });
        return true;
    }

    protected archiveRecordingLogContext(recording: NvrArchiveRecordingModel): Record<string, unknown> {
        return {
            recording_id: recording.id,
            record_kind: recording.recordKind ?? null,
            channel: recording.channel,
            start_time: recording.startTime,
            end_time: recording.endTime,
            recording_type: recording.type ?? null,
            asset_status: recording.assetStatus ?? null,
            asset_clip_id: recording.assetClipId ?? null,
        };
    }

    protected isSameArchiveRecording(
        left: NvrArchiveRecordingModel,
        right: NvrArchiveRecordingModel,
    ): boolean {
        const leftID = left.id?.trim() ?? "";
        const rightID = right.id?.trim() ?? "";
        if (leftID && rightID) {
            const leftKind = left.recordKind?.trim().toLowerCase() ?? "";
            const rightKind = right.recordKind?.trim().toLowerCase() ?? "";
            return leftID === rightID && leftKind === rightKind;
        }
        return (
            left.channel === right.channel &&
            left.startTime === right.startTime &&
            left.endTime === right.endTime &&
            (left.filePath ?? "") === (right.filePath ?? "") &&
            (left.recordKind ?? "") === (right.recordKind ?? "")
        );
    }
}
