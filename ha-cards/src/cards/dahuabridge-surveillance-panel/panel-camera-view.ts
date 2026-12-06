import type {TemplateResult} from "lit";
import {html, nothing} from "lit";
import {keyed} from "lit/directives/keyed.js";
import {repeat} from "lit/directives/repeat.js";

import {renderCameraEventCountBadges} from "../../components/surveillance-panel-event-badges";
import {
    type CameraViewportSource,
    preservePlaybackViewportSourceSelection,
    preserveCameraViewportSourceSelectionOnProfileChange,
    renderClipPlaybackViewport,
    renderNativePlaybackViewport,
    renderTimeframePlaybackViewport,
    renderPlaybackViewport,
    renderSelectedCameraViewport,
} from "../../components/surveillance-panel-media";
import {renderArchiveSeekPanel as renderArchiveSeekPanelView} from "./archive/surveillance-panel-archive-seek";
import {selectedCameraLiveStreamModel} from "./views/surveillance-panel-live-stream-model";
import {
    bridgeRecordingDownloadBusyKey as bridgeRecordingDownloadActionKey,
    selectedBridgeRecordingPlaybackForCamera as selectBridgeRecordingPlaybackForCamera,
} from "./archive/surveillance-panel-mp4-model";
import {
    selectedNativePlaybackForCamera as selectNativePlaybackForCamera,
    type SelectedNativePlaybackState,
} from "./archive/surveillance-panel-native-playback-model";
import {
    renderControlButton as renderControlPrimitive,
    renderIconButton as renderIconPrimitive,
    renderSegmentButton as renderSegmentPrimitive,
    type ControlTone,
} from "../../components/surveillance-panel-primitives";
import {
    clampStreamVolume,
    streamVolumeFromInputValue,
    streamVolumeIcon,
    streamVolumePercent,
} from "../../components/surveillance-panel-player-audio-model";
import {
    type CameraViewModel,
    displayCameraLabel,
    type PanelModel,
    supportsAuxTarget,
} from "../../domain/model";
import type {Localizer} from "../../localization";
import {
    hasCameraEventCounts,
    isRtspPlaybackStreamSource,
} from "./dahuabridge-surveillance-panel.model";
import {SurveillancePanelControls} from "./panel-controls";

/** Selected camera view with PTZ overlay, viewport buttons and audio control. */
export abstract class SurveillancePanelCameraView extends SurveillancePanelControls {
    protected renderCameraMain(model: PanelModel, camera: CameraViewModel, t: Localizer): TemplateResult {
            const lightAvailable = supportsAuxTarget(camera, "light");
            const warningLightAvailable = supportsAuxTarget(camera, "warning_light");
            const sirenAvailable = supportsAuxTarget(camera, "siren");
            const lightActive = this.isAuxTargetActive(camera, "light");
            const warningLightActive = this.isAuxTargetActive(camera, "warning_light");
            const sirenActive = this.isAuxTargetActive(camera, "siren");
            const bridgeRecordingActive = this.isBridgeRecordingActive(camera);
            const selectedPlayback = this.selectedPlaybackForCamera(camera);
            const selectedBridgeRecordingPlayback =
                selectBridgeRecordingPlaybackForCamera(this._selectedBridgeRecordingPlayback, camera);
            const selectedNativePlayback = selectNativePlaybackForCamera(this._selectedNativePlayback, camera);
            const playbackActive =
                selectedPlayback !== null ||
                selectedBridgeRecordingPlayback !== null ||
                selectedNativePlayback !== null;
            const liveStreamModel =
                selectedPlayback === null
                    ? selectedCameraLiveStreamModel(
                        camera,
                        this._selectedCameraStreamProfile,
                        this._selectedCameraStreamSource,
                        selectedNativePlayback,
                    )
                    : null;
            const selectedPlaybackProfileKey =
                selectedPlayback !== null
                    ? this._selectedPlaybackStreamProfile ?? selectedPlayback.session.recommendedProfile
                    : null;
            const selectedStreamProfileKey =
                selectedPlayback !== null
                    ? selectedPlaybackProfileKey
                    : liveStreamModel?.selectedProfileKey ?? null;
            const selectedStreamSource =
                selectedPlayback !== null
                    ? this.resolveSelectedPlaybackViewportSource(
                        selectedPlayback,
                        camera,
                        this._selectedPlaybackStreamSource,
                        selectedStreamProfileKey,
                    )
                    : liveStreamModel?.selectedSource ?? null;
            const availableStreamSources =
                selectedPlayback !== null
                    ? this.availableSelectedPlaybackViewportSources(selectedPlayback, camera, selectedStreamProfileKey)
                    : liveStreamModel?.availableSources ?? [];
            const playbackProfileKeys =
                selectedPlayback !== null ? Object.keys(selectedPlayback.session.profiles) : [];
            const cameraAudioAvailable = this.canPlaySelectedCameraAudio(
                camera,
                selectedPlayback,
                selectedBridgeRecordingPlayback,
                selectedStreamProfileKey,
                selectedStreamSource,
            );
            const audioCodecLabel = camera.audioCodec.trim();

            return html`
                <section class="main">
                    <div class="detail-shell">
                        <div class="detail-header">
                            <div class="detail-title">
                                ${displayCameraLabel(camera)} - ${camera.roomLabel} -
                                ${playbackActive ? t("view.playback") : t("view.live")}
                            </div>
                            <div class="split-row">
                <span class="badge ${camera.online ? "success" : "critical"}">
                  ${camera.online ? t("state.online") : t("state.offline")}
                </span>
                                ${camera.recordingActive
                                        ? html`<span class="badge critical">${t("badge.nvrRecording")}</span>`
                                        : nothing}
                                ${bridgeRecordingActive
                                        ? html`<span class="badge warning">${t("badge.mp4Clip")}</span>`
                                        : nothing}
                                ${repeat(
                                        camera.detections,
                                        (badge) => badge.key,
                                        (badge) =>
                                                html`<span class="badge ${badge.tone}">${badge.label}</span>`,
                                )}
                                ${camera.microphoneAvailable && audioCodecLabel
                                        ? html`<span class="badge info">${t("badge.micCodec", {codec: audioCodecLabel})}</span>`
                                        : nothing}
                                ${camera.speakerAvailable
                                        ? html`<span class="badge neutral">${t("badge.speaker")}</span>`
                                        : nothing}
                            </div>
                        </div>
                        <div class="video-panel">
                            ${((selectedPlayback === null && selectedNativePlayback === null && camera.stream.profiles.length > 1) ||
                                    (selectedPlayback !== null && playbackProfileKeys.length > 1) ||
                                    availableStreamSources.length > 1 ||
                                    hasCameraEventCounts(camera))
                                    ? html`
                                        <div class="detail-media-toolbar">
                                            ${selectedPlayback === null && selectedNativePlayback === null && camera.stream.profiles.length > 1
                                                    ? html`
                                                        <div class="detail-media-group chip-row">
                                                            ${camera.stream.profiles.map((profile) =>
                                                                    renderSegmentPrimitive(
                                                                            profile.key,
                                                                            profile.name,
                                                                            selectedStreamProfileKey ?? "",
                                                                            (key) => {
                                                                                const previousProfile = this._selectedCameraStreamProfile;
                                                                                this._selectedCameraStreamProfile = key;
                                                                                this._selectedCameraStreamSource =
                                                                                        preserveCameraViewportSourceSelectionOnProfileChange(
                                                                                                camera,
                                                                                                key,
                                                                                                this._selectedCameraStreamSource,
                                                                                        );
                                                                                this.requestUpdate(
                                                                                        "_selectedCameraStreamProfile",
                                                                                        previousProfile,
                                                                                );
                                                                            },
                                                                    ),
                                                            )}
                                                        </div>
                                                    `
                                                    : selectedPlayback !== null && playbackProfileKeys.length > 1
                                                            ? html`
                                                                <div class="detail-media-group chip-row">
                                                                    ${playbackProfileKeys.map((key) =>
                                                                            renderSegmentPrimitive(
                                                                                    key,
                                                                                    key,
                                                                                    selectedStreamProfileKey ?? "",
                                                                                    (nextKey) => {
                                                                                        const previousProfile = this._selectedPlaybackStreamProfile;
                                                                                        this._selectedPlaybackStreamProfile = nextKey;
                                                                                        this._selectedPlaybackStreamSource =
                                                                                                preservePlaybackViewportSourceSelection(
                                                                                                        selectedPlayback.session,
                                                                                                        nextKey,
                                                                                                        this._selectedPlaybackStreamSource,
                                                                                                ) ??
                                                                                                this.resolveInitialSelectedPlaybackViewportSource(
                                                                                                        selectedPlayback,
                                                                                                        camera,
                                                                                                        nextKey,
                                                                                                        this._selectedPlaybackStreamSource,
                                                                                                );
                                                                                        this.requestUpdate(
                                                                                                "_selectedPlaybackStreamProfile",
                                                                                                previousProfile,
                                                                                        );
                                                                                    },
                                                                            ),
                                                                    )}
                                                                </div>
                                                            `
                                                    : nothing}
                                            ${((selectedPlayback === null && selectedNativePlayback === null && camera.stream.profiles.length > 1) ||
                                                    (selectedPlayback !== null && playbackProfileKeys.length > 1)) &&
                                            availableStreamSources.length > 1
                                                    ? html`
                                                        <div class="detail-media-separator" aria-hidden="true"></div>`
                                                    : nothing}
                                            ${availableStreamSources.length > 1
                                                    ? html`
                                                        <div class="detail-media-group chip-row">
                                                            ${availableStreamSources.map((source) =>
                                                                    renderSegmentPrimitive(
                                                                            source,
                                                                            this.streamSourceLabel(source, t),
                                                                            selectedStreamSource ?? "",
                                                                            (key) => {
                                                                                if (selectedPlayback) {
                                                                                    const previousSource = this._selectedPlaybackStreamSource;
                                                                                    this._selectedPlaybackStreamSource =
                                                                                            key as CameraViewportSource;
                                                                                    this.requestUpdate(
                                                                                            "_selectedPlaybackStreamSource",
                                                                                            previousSource,
                                                                                    );
                                                                                    return;
                                                                                }
                                                                                const previousSource = this._selectedCameraStreamSource;
                                                                                this._selectedCameraStreamSource =
                                                                                        key as CameraViewportSource;
                                                                                this.requestUpdate(
                                                                                        "_selectedCameraStreamSource",
                                                                                        previousSource,
                                                                                );
                                                                            },
                                                                    ),
                                                            )}
                                                        </div>
                                                    `
                                                    : nothing}
                                            ${hasCameraEventCounts(camera)
                                                    ? html`
                                                        <div class="detail-media-group detail-media-group-spacer"></div>
                                                        <div class="detail-media-group detail-media-event-counts">
                                                            ${renderCameraEventCountBadges(camera, "inline", t)}
                                                        </div>
                                                    `
                                                    : nothing}
                                        </div>
                                    `
                                    : nothing}
                            <div class="viewport">
                                ${selectedPlayback
                                        ? renderPlaybackViewport(
                                                this.hass,
                                                camera.cameraEntity,
                                                selectedPlayback.session,
                                                selectedStreamProfileKey,
                                                selectedStreamSource,
                                                this._selectedCameraAudioMuted,
                                                this._selectedCameraVolume,
                                                selectedPlayback.nativeStreamSource,
                                                t,
                                        )
                                        : selectedBridgeRecordingPlayback?.recording.playbackUrl
                                                ? renderClipPlaybackViewport(
                                                        selectedBridgeRecordingPlayback.recording.playbackUrl,
                                                        displayCameraLabel(camera),
                                                        this._selectedCameraAudioMuted,
                                                        this._selectedCameraVolume,
                                                )
                                                : selectedNativePlayback?.streamSource
                                                 ? keyed(
                                                                selectedNativePlayback.streamSource,
                                                                this.renderSelectedNativePlaybackViewport(camera, selectedNativePlayback, t),
                                                        )
                                                : renderSelectedCameraViewport(
                                                        this.hass,
                                                        camera,
                                                        selectedStreamProfileKey,
                                                        this._selectedCameraStreamSource,
                                                        this._selectedCameraAudioMuted,
                                                        this._selectedCameraVolume,
                                                        {
                                                            t,
                                                        },
                                                )}
                                ${!playbackActive && this._ptzAdjusting && camera.supportsPtz
                                        ? this.renderPtzOverlay(camera, t)
                                        : nothing}
                                <div class="viewport-controls">
                                    ${selectedPlayback
                                            ? html`
                                                ${this.renderViewportIconButton(
                                                        t("button.returnLive"),
                                                        "mdi:cctv",
                                                        () => this.stopSelectedPlayback(),
                                                        {
                                                            tone: "primary",
                                                        },
                                                )}
                                                ${this.hasSnapshot(camera)
                                                        ? this.renderViewportIconButton(
                                                                t("button.snapshot"),
                                                                "mdi:camera",
                                                                () => this.openSnapshot(camera),
                                                        )
                                                        : nothing}
                                                ${selectedPlayback.recording?.downloadUrl ||
                                                selectedPlayback.recording?.exportUrl
                                                        ? this.renderViewportIconButton(
                                                                selectedPlayback.recording.downloadUrl ? t("button.download") : t("button.export"),
                                                                "mdi:download",
                                                                () => {
                                                                    if (selectedPlayback.recording) {
                                                                        void this.downloadArchiveRecording(selectedPlayback.recording);
                                                                    }
                                                                },
                                                                {
                                                                    disabled: selectedPlayback.recording
                                                                            ? this.isBusy(
                                                                                    this.archiveDownloadBusyKey(
                                                                                            selectedPlayback.recording,
                                                                                    ),
                                                                            )
                                                                            : false,
                                                                },
                                                        )
                                                        : nothing}
                                                ${this.renderSelectedCameraAudioControl(camera, t)}
                                            `
                                            : selectedBridgeRecordingPlayback
                                                    ? html`
                                                        ${this.renderViewportIconButton(
                                                                t("button.returnLive"),
                                                                "mdi:cctv",
                                                                () => this.stopSelectedBridgeRecordingPlayback(),
                                                                {
                                                                    tone: "primary",
                                                                },
                                                         )}
                                                        ${this.hasSnapshot(camera)
                                                                ? this.renderViewportIconButton(
                                                                        t("button.snapshot"),
                                                                        "mdi:camera",
                                                                        () => this.openSnapshot(camera),
                                                                )
                                                                : nothing}
                                                        ${selectedBridgeRecordingPlayback.recording.downloadUrl
                                                                ? this.renderViewportIconButton(
                                                                        t("button.download"),
                                                                        "mdi:download",
                                                                                () =>
                                                                                        this.downloadBridgeRecording(
                                                                                                selectedBridgeRecordingPlayback.recording,
                                                                                        ),
                                                                        {
                                                                            disabled: this.isBusy(
                                                                                    bridgeRecordingDownloadActionKey(
                                                                                            selectedBridgeRecordingPlayback.recording,
                                                                                    ),
                                                                            ),
                                                                        },
                                                                )
                                                                : nothing}
                                                        ${this.renderSelectedCameraAudioControl(camera, t)}
                                                    `
                                                     : selectedNativePlayback
                                                             ? html`
                                                                ${this.renderViewportIconButton(
                                                                        t("button.returnLive"),
                                                                        "mdi:cctv",
                                                                        () => this.stopSelectedNativePlayback(),
                                                                        {
                                                                            tone: "primary",
                                                                         },
                                                                 )}
                                                                 ${this.hasSnapshot(camera)
                                                                         ? this.renderViewportIconButton(
                                                                                 t("button.snapshot"),
                                                                                 "mdi:camera",
                                                                                 () => this.openSnapshot(camera),
                                                                         )
                                                                         : nothing}
                                                                 ${this.renderSelectedCameraAudioControl(camera, t)}
                                                             `
                                                             : html`
                                                                ${this.hasSnapshot(camera)
                                                                        ? this.renderViewportIconButton(
                                                                                t("button.snapshot"),
                                                                                "mdi:camera",
                                                                                () => this.openSnapshot(camera),
                                                                        )
                                                                        : nothing}
                                                                ${camera.supportsRecording
                                                                        ? this.renderViewportIconButton(
                                                                                bridgeRecordingActive ? t("button.stopMp4") : t("button.startMp4"),
                                                                                bridgeRecordingActive
                                                                                        ? "mdi:record-rec"
                                                                                        : "mdi:record-circle-outline",
                                                                                () =>
                                                                                        this.triggerRecordingAction(
                                                                                                camera,
                                                                                                bridgeRecordingActive ? "stop" : "start",
                                                                                        ),
                                                                                {
                                                                                    tone: bridgeRecordingActive ? "danger" : "warning",
                                                                                    disabled: this.isBusy(
                                                                                            `${camera.deviceId}:recording:${bridgeRecordingActive ? "stop" : "start"}`,
                                                                                    ),
                                                                                    active: bridgeRecordingActive,
                                                                                },
                                                                        )
                                                                        : nothing}
                                                                ${camera.supportsAux && lightAvailable
                                                                        ? this.renderViewportIconButton(
                                                                                lightActive ? t("button.lightSmart") : t("button.lightWhite"),
                                                                                "mdi:lightbulb-on-outline",
                                                                                () => this.triggerAuxAction(camera, "light"),
                                                                                {
                                                                                    disabled: this.isBusy(`${camera.deviceId}:aux:light`),
                                                                                    tone: lightActive ? "primary" : undefined,
                                                                                    active: lightActive,
                                                                                },
                                                                        )
                                                                        : nothing}
                                                                ${camera.supportsAux && warningLightAvailable
                                                                        ? this.renderViewportIconButton(
                                                                                warningLightActive ? t("button.warningLightOff") : t("button.warningLightOn"),
                                                                                "mdi:alarm-light-outline",
                                                                                () => this.triggerAuxAction(camera, "warning_light"),
                                                                                {
                                                                                    disabled: this.isBusy(`${camera.deviceId}:aux:warning_light`),
                                                                                    tone: warningLightActive ? "warning" : undefined,
                                                                                    active: warningLightActive,
                                                                                },
                                                                        )
                                                                        : nothing}
                                                                ${camera.supportsAux && sirenAvailable
                                                                        ? this.renderViewportIconButton(
                                                                                sirenActive ? t("button.sirenOff") : t("button.sirenOn"),
                                                                                "mdi:bullhorn",
                                                                                () => this.triggerAuxAction(camera, "siren"),
                                                                                {
                                                                                    tone: "warning",
                                                                                    disabled: this.isBusy(`${camera.deviceId}:aux:siren`),
                                                                                    active: sirenActive,
                                                                                },
                                                                        )
                                                                        : nothing}
                                                                ${cameraAudioAvailable
                                                                        ? this.renderSelectedCameraAudioControl(camera, t)
                                                                        : nothing}
                                                                ${camera.supportsPtz
                                                                        ? this.renderViewportIconButton(
                                                                                this._ptzAdjusting ? t("button.closePtz") : t("button.ptzControls"),
                                                                                "mdi:axis-arrow",
                                                                                () => {
                                                                                    const previousPtzAdjusting = this._ptzAdjusting;
                                                                                    this._ptzAdjusting = !this._ptzAdjusting;
                                                                                    this.requestUpdate("_ptzAdjusting", previousPtzAdjusting);
                                                                                },
                                                                                {
                                                                                    tone: this._ptzAdjusting ? "primary" : "neutral",
                                                                                    active: this._ptzAdjusting,
                                                                                },
                                                                        )
                                                                        : nothing}
                                                            `}
                                </div>
                            </div>
                            ${renderArchiveSeekPanelView({
                                t,
                                camera,
                                archiveDate: this._archiveDate,
                                archiveSeekSecond: this._archiveSeekSecond,
                                callbacks: {
                                    onSelectArchiveDate: (value) => this.selectArchiveDate(value),
                                    onInputArchiveSecond: (second) => {
                                        this._archiveSeekSecond = second;
                                    },
                                    onStartPlayback: (targetCamera, seekTime) => {
                                        void this.startNativeArchivePlayback(targetCamera, seekTime);
                                    },
                                },
                            })}
                        </div>
                    </div>
                </section>
            `;
    }

    protected renderPtzOverlay(camera: CameraViewModel, t: Localizer): TemplateResult {
        return html`
            <div class="ptz-overlay">
                <div class="ptz-card">
                    <div class="panel-title">
                        <span>${t("button.ptzControls")}</span>
                        <span class="badge info">${t("ptz.adjusting")}</span>
                    </div>
                    <div class="ptz-grid">
                        <span></span>
                        ${this.renderPtzButton(camera, "up", "mdi:chevron-up", !camera.supportsPtzTilt)}
                        <span></span>
                        ${this.renderPtzButton(camera, "left", "mdi:chevron-left", !camera.supportsPtzPan)}
                        ${this.renderPtzButton(camera, "stop", "mdi:stop-circle-outline", false)}
                        ${this.renderPtzButton(camera, "right", "mdi:chevron-right", !camera.supportsPtzPan)}
                        <span></span>
                        ${this.renderPtzButton(camera, "down", "mdi:chevron-down", !camera.supportsPtzTilt)}
                        <span></span>
                    </div>
                    <div class="control-row">
                        ${this.renderControlButton(
                                t("button.zoomIn"),
                                "mdi:magnify-plus-outline",
                                () => this.triggerPtzAction(camera, "zoom_in"),
                                {disabled: !camera.supportsPtzZoom},
                        )}
                        ${this.renderControlButton(
                                t("button.zoomOut"),
                                "mdi:magnify-minus-outline",
                                () => this.triggerPtzAction(camera, "zoom_out"),
                                {disabled: !camera.supportsPtzZoom},
                        )}
                        ${this.renderControlButton(
                                t("button.focusFar"),
                                "mdi:crosshairs-plus",
                                () => this.triggerPtzAction(camera, "focus_far"),
                                {disabled: !camera.supportsPtzFocus},
                        )}
                        ${this.renderControlButton(
                                t("button.focusNear"),
                                "mdi:crosshairs",
                                () => this.triggerPtzAction(camera, "focus_near"),
                                {disabled: !camera.supportsPtzFocus},
                        )}
                    </div>
                </div>
            </div>
        `;
    }

    protected renderPtzButton(
        camera: CameraViewModel,
        command: string,
        icon: string,
        disabled: boolean,
    ): TemplateResult {
        return renderIconPrimitive(
            command,
            icon,
            () => {
                void this.triggerPtzAction(camera, command);
            },
            (nextIcon) => this.renderIcon(nextIcon),
            {disabled},
        );
    }

    protected renderControlButton(
        label: string,
        icon: string,
        onClick: () => void,
        options: {
            disabled?: boolean;
            tone?: "neutral" | "primary" | "warning" | "danger";
            compact?: boolean;
            active?: boolean;
        } = {},
    ): TemplateResult {
        return renderControlPrimitive(
            label,
            icon,
            onClick,
            (nextIcon) => this.renderIcon(nextIcon),
            options,
        );
    }

    protected renderViewportIconButton(
        label: string,
        icon: string,
        onClick: () => void,
        options: {
            disabled?: boolean;
            tone?: ControlTone;
            active?: boolean;
        } = {},
    ): TemplateResult {
        return renderIconPrimitive(
            label,
            icon,
            onClick,
            (nextIcon) => this.renderIcon(nextIcon),
            options,
        );
    }

    protected renderSelectedNativePlaybackViewport(
        camera: CameraViewModel,
        playback: SelectedNativePlaybackState,
        t: Localizer,
    ): TemplateResult {
        const streamSource = playback.streamSource.trim();
        if (isRtspPlaybackStreamSource(streamSource)) {
            return renderNativePlaybackViewport(
                this.hass,
                camera.cameraEntity,
                streamSource,
                displayCameraLabel(camera),
                this._selectedCameraAudioMuted,
                this._selectedCameraVolume,
                t,
                playback.fallbackStreamSource ?? null,
            );
        }
        return renderTimeframePlaybackViewport(
            streamSource,
            displayCameraLabel(camera),
            this._selectedCameraAudioMuted,
            this._selectedCameraVolume,
            t,
        );
    }

    protected renderSelectedCameraAudioControl(camera: CameraViewModel, t: Localizer): TemplateResult {
        const volume = clampStreamVolume(this._selectedCameraVolume);
        const muted = this._selectedCameraAudioMuted || volume <= 0;
        const title = muted ? t("button.enableStreamAudio") : t("button.disableStreamAudio");
        const stopControlEvent = (event: Event): void => {
            event.stopPropagation();
        };
        const handleVolumeInput = (event: Event): void => {
            event.preventDefault();
            event.stopPropagation();
            this.setSelectedCameraVolume(
                streamVolumeFromInputValue((event.currentTarget as HTMLInputElement).value),
            );
        };

        return html`
            <div class="stream-volume-control" @click=${stopControlEvent}>
                ${this.renderViewportIconButton(
                        title,
                        streamVolumeIcon(muted, volume),
                        () => void this.toggleSelectedCameraAudio(camera),
                        {
                            tone: muted ? "neutral" : "primary",
                            active: !muted,
                        },
                )}
                <div class="volume-popover" @click=${stopControlEvent} @pointerdown=${stopControlEvent}>
                    <input
                            class="volume-slider"
                            type="range"
                            min="0"
                            max="100"
                            step="1"
                            .value=${String(streamVolumePercent(volume))}
                            title=${t("button.streamVolume")}
                            aria-label=${t("button.streamVolume")}
                            @input=${handleVolumeInput}
                            @change=${handleVolumeInput}
                    />
                </div>
            </div>
        `;
    }

    protected renderIcon(icon: string): TemplateResult {
        return html`
            <ha-icon .icon=${icon}></ha-icon>`;
    }
}
