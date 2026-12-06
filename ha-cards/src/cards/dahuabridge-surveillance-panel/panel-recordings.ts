import {PlaybackLifecycle} from "./playback-lifecycle";
import {bridgeRecordingDownloadBusyKey as bridgeRecordingDownloadActionKey} from "./archive/surveillance-panel-mp4-model";
import {isArchiveEventRecording} from "./archive/surveillance-panel-native-playback-model";
import type {
    BridgeRecordingClipModel,
    NvrArchiveRecordingModel,
} from "../../domain/archive";
import {
    exportArchiveRecording,
    waitForArchiveExportCompletion,
} from "../../ha/bridge-archive";
import {
    type CameraViewModel,
    displayCameraLabel,
    type PanelModel,
} from "../../domain/model";
import {openExternalUrl} from "../../utils/browser";
import {redactUrlForLog} from "../../utils/logging";
import {SurveillancePanelPlayback} from "./panel-playback";

/** Launching archive, MP4 and clip playback and downloading recordings. */
export abstract class SurveillancePanelRecordings extends SurveillancePanelPlayback {
    protected async launchArchivePlayback(
        model: PanelModel,
        recording: NvrArchiveRecordingModel,
    ): Promise<void> {
        const archiveSource = this.resolveArchiveSource(model);
        if (isArchiveEventRecording(recording)) {
            if (archiveSource) {
                this.activateArchiveSourceForPlayback(archiveSource);
                await this.startNativeArchiveEventPlayback(archiveSource, recording);
                return;
            }
            if (recording.assetPlaybackUrl) {
                this.playIndexedArchiveRecording(
                    model,
                    recording,
                    null,
                    null,
                );
                return;
            }
            if (recording.exportUrl) {
                await this.launchArchiveClipPlayback(model, recording);
                return;
            }
        }

        await this.launchArchiveMp4Playback(model, recording);
    }

    protected async launchArchiveMp4Playback(
        model: PanelModel,
        recording: NvrArchiveRecordingModel,
    ): Promise<void> {
        const archiveSource = this.resolveArchiveSource(model);
        if (recording.assetPlaybackUrl) {
            this.playIndexedArchiveRecording(
                model,
                recording,
                archiveSource?.deviceId ?? null,
                archiveSource?.rootDeviceId ?? null,
            );
            return;
        }
        if (recording.exportUrl) {
            await this.launchArchiveClipPlayback(model, recording);
            return;
        }

        this._errorMessage = this.t()("error.smdPlaybackUnavailable");
    }

    protected async launchArchiveClipPlayback(
        model: PanelModel,
        recording: NvrArchiveRecordingModel,
    ): Promise<void> {
        if (recording.assetPlaybackUrl) {
            const archiveSource = this.resolveArchiveSource(model);
            this.playIndexedArchiveRecording(model, recording, archiveSource?.deviceId ?? null, archiveSource?.rootDeviceId ?? null);
            return;
        }
        const archiveSource = this.resolveArchiveSource(model);
        const browserBridgeUrl = archiveSource?.bridgeBaseUrl ?? null;
        if (!archiveSource || !recording.exportUrl) {
            this._errorMessage = this.t()("error.playbackSourceUnavailable");
            return;
        }

        const busyKey = this.playbackBusyKey(recording);
        if (this.isBusy(busyKey)) {
            return;
        }
        const operation = this.beginPlaybackOperation(busyKey);
        const nextBusy = new Set(this._busyActions);
        nextBusy.add(busyKey);
        this._busyActions = nextBusy;
        this._errorMessage = "";

        try {
            this.logMedia("card panel archive clip playback export request", {
                ...this.archiveRecordingLogContext(recording),
                device_id: archiveSource.deviceId,
                url: redactUrlForLog(recording.exportUrl),
            });
            const startedClip = await exportArchiveRecording(recording.exportUrl, browserBridgeUrl, operation.signal);
            if (!operation.isCurrent()) return;
            const completedClip = await waitForArchiveExportCompletion(startedClip, browserBridgeUrl, operation.signal);
            if (!operation.isCurrent()) return;
            if (!completedClip.playbackUrl) {
                throw new Error(this.t()("error.archiveExportNoPlayback"));
            }
            this.patchArchiveRecordingExportClip(recording, completedClip);
            this._selectedPlayback = null;
            this._selectedPlaybackStreamProfile = null;
            this._selectedPlaybackStreamSource = null;
            void this.clearCameraNativePlaybackSource(this._selectedNativePlayback?.cameraEntityId ?? null);
            this._selectedNativePlayback = null;
            this._selectedBridgeRecordingPlayback = {
                sourceDeviceId: archiveSource.deviceId,
                recording: {
                    id: completedClip.id,
                    streamId: completedClip.id,
                    rootDeviceId: archiveSource.rootDeviceId,
                    sourceDeviceId: archiveSource.deviceId,
                    deviceKind: "nvr_channel",
                    name: displayCameraLabel(archiveSource),
                    channel: recording.channel,
                    profile: "stable",
                    status: completedClip.status,
                    startedAt: recording.startTime,
                    endedAt: null,
                    sourceStartTime: recording.startTime,
                    sourceEndTime: recording.endTime,
                    durationMs: completedClip.durationMs,
                    bytes: null,
                    fileName: null,
                    playbackUrl: completedClip.playbackUrl,
                    downloadUrl: completedClip.downloadUrl,
                    error: completedClip.error,
                },
            };
            this._selectedCameraAudioMuted = true;
            this.logMedia("card panel archive clip playback selected", {
                ...this.archiveRecordingLogContext(recording),
                device_id: archiveSource.deviceId,
                clip_id: completedClip.id,
                playback_url: redactUrlForLog(completedClip.playbackUrl),
            });
        } catch (error) {
            if (!operation.isCurrent()) return;
            this._errorMessage =
                error instanceof Error ? error.message : this.t()("error.archivePlaybackExportFailed");
            this.logMedia("card panel archive clip playback failed", {
                ...this.archiveRecordingLogContext(recording),
                device_id: archiveSource?.deviceId,
                error: this._errorMessage,
            });
        } finally {
            this.finishPlaybackOperation(operation);
        }
    }

    protected downloadBridgeRecording(recording: BridgeRecordingClipModel): void {
        if (!recording.downloadUrl) {
            return;
        }

        const busyKey = bridgeRecordingDownloadActionKey(recording);
        if (this.isBusy(busyKey)) {
            return;
        }

        const nextBusy = new Set(this._busyActions);
        nextBusy.add(busyKey);
        this._busyActions = nextBusy;

        try {
            this.logMedia("card panel bridge recording download open", {
                recording_id: recording.id,
                url: redactUrlForLog(recording.downloadUrl),
            });
            openExternalUrl(recording.downloadUrl);
        } finally {
            const reducedBusy = new Set(this._busyActions);
            reducedBusy.delete(busyKey);
            this._busyActions = reducedBusy;
        }
    }

    protected playBridgeRecording(
        camera: CameraViewModel,
        recording: BridgeRecordingClipModel,
    ): void {
        if (!recording.playbackUrl) {
            return;
        }
        this.beginPlaybackOperation();
        this._selectedPlayback = null;
        this._selectedPlaybackStreamProfile = null;
        this._selectedPlaybackStreamSource = null;
        void this.clearCameraNativePlaybackSource(this._selectedNativePlayback?.cameraEntityId ?? null);
        this._selectedNativePlayback = null;
        this._selectedBridgeRecordingPlayback = {
            sourceDeviceId: camera.deviceId,
            recording,
        };
        this._selectedCameraAudioMuted = true;
        this.logMedia("card panel bridge recording playback selected", {
            device_id: camera.deviceId,
            recording_id: recording.id,
            playback_url: recording.playbackUrl ? redactUrlForLog(recording.playbackUrl) : null,
        });
    }

    protected async downloadArchiveRecording(
        recording: NvrArchiveRecordingModel,
        format: "asset" | "raw" = "asset",
    ): Promise<void> {
        if (format === "raw" && recording.downloadUrl) {
            this.logMedia("card panel archive download open", {
                ...this.archiveRecordingLogContext(recording),
                url: redactUrlForLog(recording.downloadUrl),
            });
            openExternalUrl(recording.downloadUrl);
            return;
        }

        if (recording.assetDownloadUrl) {
            this.logMedia("card panel archive asset download open", {
                ...this.archiveRecordingLogContext(recording),
                clip_id: recording.assetClipId,
                url: redactUrlForLog(recording.assetDownloadUrl),
            });
            openExternalUrl(recording.assetDownloadUrl);
            return;
        }

        if (recording.downloadUrl && !recording.exportUrl) {
            this.logMedia("card panel archive download open", {
                ...this.archiveRecordingLogContext(recording),
                url: redactUrlForLog(recording.downloadUrl),
            });
            openExternalUrl(recording.downloadUrl);
            return;
        }

        if (!recording.exportUrl) {
            return;
        }

        const busyKey = this.archiveDownloadBusyKey(recording);
        if (this.isBusy(busyKey)) {
            return;
        }
        const lifecycle = new PlaybackLifecycle();
        this._downloadLifecycles.set(busyKey, lifecycle);
        const operation = lifecycle.begin();

        const nextBusy = new Set(this._busyActions);
        nextBusy.add(busyKey);
        this._busyActions = nextBusy;
        this._errorMessage = "";

        try {
            this.logMedia("card panel archive export request", {
                ...this.archiveRecordingLogContext(recording),
                url: redactUrlForLog(recording.exportUrl),
            });
            const startedClip = await exportArchiveRecording(recording.exportUrl, null, operation.signal);
            if (!operation.isCurrent()) return;
            this.logMedia("card panel archive export started", {
                ...this.archiveRecordingLogContext(recording),
                clip_id: startedClip.id,
                status: startedClip.status,
            });
            const completedClip = await waitForArchiveExportCompletion(startedClip, null, operation.signal);
            if (!operation.isCurrent()) return;
            if (!completedClip.downloadUrl) {
                throw new Error(this.t()("error.archiveExportNoDownload"));
            }
            this.patchArchiveRecordingExportClip(recording, completedClip);
            this.logMedia("card panel archive export completed", {
                ...this.archiveRecordingLogContext(recording),
                clip_id: completedClip.id,
                download_url: redactUrlForLog(completedClip.downloadUrl),
            });
            openExternalUrl(completedClip.downloadUrl);
        } catch (error) {
            if (!operation.isCurrent()) return;
            this._errorMessage =
                error instanceof Error ? error.message : this.t()("error.archiveExportFailed");
            this.logMedia("card panel archive export failed", {
                ...this.archiveRecordingLogContext(recording),
                error: this._errorMessage,
            });
        } finally {
            if (this._downloadLifecycles.get(busyKey) === lifecycle) {
                this._downloadLifecycles.delete(busyKey);
                const reducedBusy = new Set(this._busyActions);
                reducedBusy.delete(busyKey);
                this._busyActions = reducedBusy;
            }
        }
    }
}
