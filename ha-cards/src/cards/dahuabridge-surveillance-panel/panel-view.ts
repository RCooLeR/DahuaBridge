import type {TemplateResult} from "lit";
import {html, nothing} from "lit";
import {repeat} from "lit/directives/repeat.js";

import {renderSurveillancePanelEvents} from "./views/surveillance-panel-events";
import {renderSurveillancePanelHeader} from "./views/surveillance-panel-header";
import {renderSurveillancePanelSidebar} from "./views/surveillance-panel-sidebar";
import {renderSurveillancePanelOverview} from "./views/surveillance-panel-overview";
import {renderSurveillancePanelInspector} from "./inspector/surveillance-panel-inspector";
import {localizeIntercomStatus} from "../../components/surveillance-panel-intercom-status";
import {
    renderArchiveRecordings,
    renderBridgeRecordings,
} from "./archive/surveillance-panel-archive";
import {
    availableStreamViewportSources,
    cameraImageSrc,
    type CameraViewportSource,
    defaultOverviewStreamProfileKey,
    renderSelectedCameraViewport,
    renderSelectedVtoViewport,
    resolveOverviewCameraViewportSource,
    resolveStreamViewportSource,
} from "../../components/surveillance-panel-media";
import {ARCHIVE_PAGE_SIZE} from "./archive/surveillance-panel-archive-state-model";
import {
    bridgeRecordingDownloadBusyKey as bridgeRecordingDownloadActionKey,
    MP4_PAGE_SIZE,
} from "./archive/surveillance-panel-mp4-model";
import {renderSegmentButton as renderSegmentPrimitive} from "../../components/surveillance-panel-primitives";
import {DEFAULT_STREAM_VOLUME} from "../../components/surveillance-panel-player-audio-model";
import type {
    CameraViewModel,
    PanelModel,
    VtoViewModel,
} from "../../domain/model";
import {createLocalizer, type Localizer} from "../../localization";
import {
    boundedEventHistoryPage,
    buildTimelineEventFilterOptions,
    EVENT_FILTER_ALL,
    filterTimelineEvents,
    historyPageCount,
    matchesSidebarFilters,
    overviewLayoutForCount,
    visibleTimelineEvents,
    vtoBadgeClass,
    vtoBadgeTone,
} from "./surveillance-panel-state";
import {
    BRIDGE_LOGO_URL,
    EVENT_WINDOW_OPTIONS,
    pageCountForItems,
    localizedArchiveEventTypeOptions,
    boundedPageIndex,
    slicePage,
} from "./dahuabridge-surveillance-panel.model";
import {SurveillancePanelCameraView} from "./panel-camera-view";

/** Main area dispatch, VTO and overview views, inspector, archive tabs, events, sidebar and header. */
export abstract class SurveillancePanelView extends SurveillancePanelCameraView {
    protected renderSidebar(model: PanelModel): TemplateResult {
        const t = createLocalizer(model.language);
        return renderSurveillancePanelSidebar({
            model,
            t,
            sidebarOpen: this._sidebarOpen,
            searchText: this._searchText,
            sidebarFilter: this._sidebarFilter,
            selection: this._selection,
            onSearchInput: this.handleSearchInput,
            onSelectFilter: (filter) => {
                const previousFilter = this._sidebarFilter;
                this._sidebarFilter = filter;
                this.requestUpdate("_sidebarFilter", previousFilter);
            },
            onSelectNvr: (nvr) => this.selectNvr(nvr),
            onSelectCamera: (camera) => this.selectCamera(camera),
            onSelectVto: (vto) => this.selectVto(vto),
            renderIcon: (icon) => this.renderIcon(icon),
            matchesSidebarFilters: (label, secondary, kind, highlighted) =>
                matchesSidebarFilters(
                    this._searchText,
                    this._sidebarFilter,
                    label,
                    secondary,
                    kind,
                    highlighted,
                ),
        });
    }

    protected renderHeader(model: PanelModel): TemplateResult {
        const t = createLocalizer(model.language);
        const inspectorAvailable =
            model.selectedCamera !== null || model.selectedNvr !== null || model.selectedVto !== null;
        return renderSurveillancePanelHeader({
            model,
            t,
            bridgeLogoUrl: BRIDGE_LOGO_URL,
            sidebarOpen: this._sidebarOpen,
            inspectorOpen: this._inspectorOpen,
            inspectorAvailable,
            onSelectOverview: () => this.selectOverview(),
            onToggleSidebar: () => {
                const previousSidebarOpen = this._sidebarOpen;
                this._sidebarOpen = !this._sidebarOpen;
                this.requestUpdate("_sidebarOpen", previousSidebarOpen);
            },
            onToggleInspector: () => {
                if (!inspectorAvailable) {
                    return;
                }
                const previousInspectorOpen = this._inspectorOpen;
                this._inspectorOpen = !this._inspectorOpen;
                this.requestUpdate("_inspectorOpen", previousInspectorOpen);
            },
            renderIcon: (icon) => this.renderIcon(icon),
            vtoBadgeTone,
        });
    }

    protected renderMain(model: PanelModel): TemplateResult {
        const t = createLocalizer(model.language);
        if (model.selectedCamera) {
            return this.renderCameraMain(model, model.selectedCamera, t);
        }

        if (model.selectedVto) {
            return this.renderVtoMain(model, model.selectedVto, t);
        }

        return this.renderOverviewMain(model, t);
    }

    protected renderVtoMain(model: PanelModel, vto: VtoViewModel, t: Localizer): TemplateResult {
            const availableVtoStreamSources = availableStreamViewportSources(
                vto.stream,
                this._selectedVtoStreamProfile,
                Boolean(vto.cameraEntity),
            );
            const effectiveVtoStreamSource = resolveStreamViewportSource(
                vto.stream,
                this._selectedVtoStreamSource,
                this._selectedVtoStreamProfile,
                Boolean(vto.cameraEntity),
            );

            return html`
                <section class="main">
                    <div class="detail-shell">
                        <div class="detail-header">
                            <div class="detail-title">
                                ${vto.label} - ${vto.roomLabel} - ${vto.online ? t("state.online") : t("state.offline")} -
                                ${vto.callStateText}
                            </div>
                            <div class="split-row">
                <span class="badge ${vtoBadgeClass(vto)}">
                  ${vto.callStateText}
                                </span>
                                <span class="badge ${this.selectedVtoMicrophoneBadgeTone()}">
                  ${localizeIntercomStatus(this._selectedVtoMicrophoneState, t)}
                </span>
                                ${vto.doorbell
                                        ? html`<span class="badge warning">${t("badge.doorbell")}</span>`
                                        : nothing}
                                ${vto.tamper
                                        ? html`<span class="badge critical">${t("badge.tamper")}</span>`
                                        : nothing}
                            </div>
                        </div>
                        <div class="video-panel">
                            ${vto.stream.profiles.length > 0 || availableVtoStreamSources.length > 0
                                    ? html`
                                        <div class="detail-media-toolbar">
                                            ${vto.stream.profiles.length > 0
                                                    ? html`
                                                        <div class="detail-media-group chip-row">
                                                            ${vto.stream.profiles.map((profile) =>
                                                                    renderSegmentPrimitive(
                                                                            profile.key,
                                                                            profile.name,
                                                                            this._selectedVtoStreamProfile ?? "",
                                                                            (key) => {
                                                                                const previousProfile = this._selectedVtoStreamProfile;
                                                                                this._selectedVtoStreamProfile = key;
                                                                                this._selectedVtoStreamSource = resolveStreamViewportSource(
                                                                                        vto.stream,
                                                                                        this._selectedVtoStreamSource,
                                                                                        key,
                                                                                        Boolean(vto.cameraEntity),
                                                                                );
                                                                                this.requestUpdate(
                                                                                        "_selectedVtoStreamProfile",
                                                                                        previousProfile,
                                                                                );
                                                                            },
                                                                    ),
                                                            )}
                                                        </div>
                                                    `
                                                    : nothing}
                                            ${vto.stream.profiles.length > 0 && availableVtoStreamSources.length > 0
                                                    ? html`
                                                        <div class="detail-media-separator" aria-hidden="true"></div>`
                                                    : nothing}
                                            ${availableVtoStreamSources.length > 0
                                                    ? html`
                                                        <div class="detail-media-group chip-row">
                                                            ${availableVtoStreamSources.map((source) =>
                                                                    renderSegmentPrimitive(
                                                                            source,
                                                                            this.streamSourceLabel(source, t),
                                                                            effectiveVtoStreamSource ?? "",
                                                                            (key) => {
                                                                                const previousSource = this._selectedVtoStreamSource;
                                                                                this._selectedVtoStreamSource =
                                                                                        key as CameraViewportSource;
                                                                                this.requestUpdate(
                                                                                        "_selectedVtoStreamSource",
                                                                                        previousSource,
                                                                                );
                                                                            },
                                                                    ),
                                                            )}
                                                        </div>
                                                    `
                                                    : nothing}
                                        </div>
                                    `
                                    : nothing}
                            <div class="viewport">
                                ${renderSelectedVtoViewport(
                                        this.hass,
                                        vto,
                                        this._selectedVtoStreamPlaying,
                                        this._selectedVtoStreamProfile,
                                        effectiveVtoStreamSource,
                                        t,
                                )}
                                <div class="viewport-controls">
                                    ${this.hasVtoSnapshot(vto)
                                            ? this.renderViewportIconButton(
                                                    t("button.snapshot"),
                                                    "mdi:camera",
                                                    () => this.openVtoSnapshot(vto),
                                            )
                                            : nothing}
                                    ${vto.recordingStartUrl || vto.recordingStopUrl
                                            ? this.renderViewportIconButton(
                                                    vto.bridgeRecordingActive ? t("button.stopMp4") : t("button.startMp4"),
                                                    vto.bridgeRecordingActive ? "mdi:record-rec" : "mdi:record-circle-outline",
                                                    () => void this.triggerVtoBridgeRecording(vto),
                                                    {
                                                        tone: vto.bridgeRecordingActive ? "danger" : "warning",
                                                        disabled: this.isBusy("vto:bridge_recording"),
                                                        active: vto.bridgeRecordingActive,
                                                    },
                                            )
                                            : nothing}
                                    ${this.hasPlayableVtoStream(vto)
                                            ? this.renderViewportIconButton(
                                                    this._selectedVtoStreamPlaying ? t("button.stopStream") : t("button.playStream"),
                                                    this._selectedVtoStreamPlaying
                                                            ? "mdi:stop-circle-outline"
                                                            : "mdi:play-circle-outline",
                                                    () => {
                                                        const previousPlaying = this._selectedVtoStreamPlaying;
                                                        this._selectedVtoStreamPlaying = !this._selectedVtoStreamPlaying;
                                                        this.requestUpdate("_selectedVtoStreamPlaying", previousPlaying);
                                                    },
                                                    {
                                                        tone: this._selectedVtoStreamPlaying ? "warning" : "primary",
                                                        active: this._selectedVtoStreamPlaying,
                                                    },
                                            )
                                            : nothing}
                                    ${vto.capabilities.browserMicrophoneSupported && this.hasAvailableVtoIntercom(vto)
                                            ? this.renderViewportIconButton(
                                                    this._selectedVtoMicrophoneState.enabled ? t("button.disableMic") : t("button.enableMic"),
                                                    this._selectedVtoMicrophoneState.enabled ? "mdi:microphone-off" : "mdi:microphone",
                                                    () => {
                                                        void (this._selectedVtoMicrophoneState.enabled
                                                                ? this.stopSelectedVtoMicrophone()
                                                                : this.startSelectedVtoMicrophone(vto));
                                                    },
                                                    {
                                                        tone: this._selectedVtoMicrophoneState.enabled ? "warning" : "neutral",
                                                        active: this._selectedVtoMicrophoneState.enabled,
                                                    },
                                            )
                                            : nothing}
                                    ${vto.locks.filter((lock) => lock.hasUnlockButtonEntity || Boolean(lock.unlockActionUrl)).length > 0
                                            ? repeat(
                                                    vto.locks.filter(
                                                            (lock) => lock.hasUnlockButtonEntity || Boolean(lock.unlockActionUrl),
                                                    ),
                                                    (lock) => lock.deviceId,
                                                    (lock) =>
                                                            this.renderViewportIconButton(
                                                                    vto.locks.length === 1
                                                                            ? t("button.unlock")
                                                                            : t("button.unlockTarget", {target: lock.label}),
                                                                    "mdi:lock-open-variant",
                                                                    () =>
                                                                            this.triggerVtoButtonAction(
                                                                                    `vto-lock:${lock.deviceId}:unlock`,
                                                                                    lock.unlockButtonEntityId,
                                                                                    lock.unlockActionUrl,
                                                                            ),
                                                                    {
                                                                        tone: "primary",
                                                                        disabled: this.isBusy(`vto-lock:${lock.deviceId}:unlock`),
                                                                    },
                                                            ),
                                            )
                                            : vto.hasUnlockButtonEntity || vto.unlockActionUrl
                                                    ? this.renderViewportIconButton(
                                                            t("button.unlock"),
                                                            "mdi:lock-open-variant",
                                                            () =>
                                                                    this.triggerVtoButtonAction(
                                                                            "vto:unlock",
                                                                            vto.unlockButtonEntityId,
                                                                            vto.unlockActionUrl,
                                                                    ),
                                                            {
                                                                tone: "primary",
                                                                disabled: this.isBusy("vto:unlock"),
                                                            },
                                                    )
                                                    : nothing}
                                    ${vto.callState === "ringing" && (vto.hasAnswerButtonEntity || vto.answerActionUrl)
                                            ? this.renderViewportIconButton(
                                                    t("button.answerCall"),
                                                    "mdi:phone",
                                                    () =>
                                                            this.triggerVtoButtonAction(
                                                                    "vto:answer",
                                                                    vto.answerButtonEntityId,
                                                                    vto.answerActionUrl,
                                                            ),
                                                    {
                                                        tone: "warning",
                                                        disabled: this.isBusy("vto:answer"),
                                                    },
                                            )
                                            : nothing}
                                    ${(vto.callState === "ringing" || vto.callState === "active") &&
                                    (vto.hasHangupButtonEntity || vto.hangupActionUrl)
                                            ? this.renderViewportIconButton(
                                                    t("button.hangUp"),
                                                    "mdi:phone-hangup",
                                                    () =>
                                                            this.triggerVtoButtonAction(
                                                                    "vto:hangup",
                                                                    vto.hangupButtonEntityId,
                                                                    vto.hangupActionUrl,
                                                            ),
                                                    {
                                                        tone: "danger",
                                                        disabled: this.isBusy("vto:hangup"),
                                                    },
                                            )
                                            : nothing}
                                </div>
                            </div>
                        </div>
                    </div>
                </section>
            `;
    }

    protected renderOverviewMain(model: PanelModel, t: Localizer): TemplateResult {
        const overviewTiles = [...model.vtos, ...model.cameras];
        if (overviewTiles.length === 0) {
            return html`
                <section class="main">
                    <div class="detail-main">
                        <div class="panel">
                            <div class="panel-title">${t("panel.noDevicesTitle")}</div>
                            <div class="muted">
                                ${t("panel.noDevicesBody")}
                            </div>
                            <div class="muted">
                                ${t("panel.noDevicesHint")}
                            </div>
                        </div>
                    </div>
                </section>
            `;
        }

        const layout = overviewLayoutForCount(overviewTiles.length);

        return renderSurveillancePanelOverview({
            t,
            overviewTiles,
            layout,
            selection: this._selection,
            ptzAdjusting: this._ptzAdjusting,
            onSelectCamera: (camera) => this.selectCamera(camera),
            onSelectVto: (vto) => this.selectVto(vto),
            onOpenSnapshot: (camera) => this.openSnapshot(camera),
            onTriggerRecording: (camera, action) => this.triggerRecordingAction(camera, action),
            onTriggerAux: (camera, output) => this.triggerAuxAction(camera, output),
            onEnablePtz: (camera) => {
                this.selectCamera(camera);
                this._ptzAdjusting = true;
            },
            onToggleCameraAudio: (camera) => this.toggleOverviewCameraAudio(camera),
            onVtoUnlock: (vto) =>
                this.triggerVtoButtonAction("vto:unlock", vto.unlockButtonEntityId, vto.unlockActionUrl),
            onVtoAnswer: (vto) =>
                this.triggerVtoButtonAction("vto:answer", vto.answerButtonEntityId, vto.answerActionUrl),
            onVtoHangup: (vto) =>
                this.triggerVtoButtonAction("vto:hangup", vto.hangupButtonEntityId, vto.hangupActionUrl),
            onOpenVtoSnapshot: (vto) => this.openVtoSnapshot(vto),
            onToggleVtoRecording: (vto) => {
                void this.triggerVtoBridgeRecording(vto);
            },
            onToggleVtoStream: (vto) => this.toggleOverviewVtoStream(vto),
            onToggleVtoMicrophone: (vto) => {
                void (this._selectedVtoMicrophoneState.enabled
                    ? this.stopSelectedVtoMicrophone()
                    : this.startSelectedVtoMicrophone(vto));
            },
            renderIcon: (icon) => this.renderIcon(icon),
            renderCameraViewport: (camera) => {
                const profileKey = defaultOverviewStreamProfileKey(camera.stream);
                const source = resolveOverviewCameraViewportSource(camera, profileKey);
                return renderSelectedCameraViewport(
                    this.hass,
                    camera,
                    profileKey,
                    source,
                    this.isOverviewCameraMuted(camera),
                    DEFAULT_STREAM_VOLUME,
                    {
                        controls: false,
                        preload: "none",
                        fallbackOrder: ["hls", "dash"],
                        includeSubstreamFallback: false,
                        manageAudioExternally: true,
                        t,
                    },
                );
            },
            isCameraMuted: (camera) => this.isOverviewCameraMuted(camera),
            cameraImageSrc: (cameraEntity, snapshotUrl) =>
                cameraImageSrc(cameraEntity, snapshotUrl),
            renderVtoViewport: (vto, playing) =>
                renderSelectedVtoViewport(
                    this.hass,
                    vto,
                    playing,
                    this._selectedVtoStreamProfile,
                    this._selectedVtoStreamSource,
                    t,
                ),
            canOpenSnapshot: (camera) => this.hasSnapshot(camera),
            canOpenVtoSnapshot: (vto) => this.hasVtoSnapshot(vto),
            isBridgeRecordingActive: (camera) => this.isBridgeRecordingActive(camera),
            isVtoBridgeRecordingActive: (vto) => vto.bridgeRecordingActive,
            isAuxActive: (camera, output) => this.isAuxTargetActive(camera, output),
            isVtoStreamPlaying: (vto) =>
                this._selectedVtoStreamPlaying &&
                this._selection.kind === "vto" &&
                this._selection.deviceId === vto.deviceId,
            isVtoMicrophoneActive: () => this._selectedVtoMicrophoneState.enabled,
            hasPlayableVtoStream: (vto) => this.hasPlayableVtoStream(vto),
            hasAvailableVtoIntercom: (vto) => this.hasAvailableVtoIntercom(vto),
            isBusy: (key) => this.isBusy(key),
            vtoBadgeClass,
        });
    }

    protected renderInspector(model: PanelModel): TemplateResult | typeof nothing {
        if (!model.selectedCamera && !model.selectedNvr && !model.selectedVto) {
            return nothing;
        }
        const t = createLocalizer(model.language);

        return renderSurveillancePanelInspector({
            model,
            t,
            inspectorOpen: this._inspectorOpen,
            errorMessage: this._errorMessage,
            detailTab: this._detailTab,
            eventContent: model.selectedCamera
                ? this.renderCameraArchiveEvents(model)
                : model.selectedVto
                    ? this.renderEvents(model)
                    : nothing,
            archiveContent:
                model.selectedCamera || model.selectedNvr ? this.renderArchiveTab(model) : nothing,
            mp4Content: model.selectedCamera
                ? this.renderBridgeMp4Tab(model.selectedCamera, t)
                : nothing,
            renderIcon: (icon) => this.renderIcon(icon),
            isBusy: (key) => this.isBusy(key),
            onSelectDetailTab: (tab) => {
                const previousDetailTab = this._detailTab;
                this._detailTab = tab;
                this.requestUpdate("_detailTab", previousDetailTab);
            },
            onSelectLiveSource: (camera, source) => this.setCameraLiveSource(camera, source),
            onVtoSwitchAction: (key, entityId, enabled, fallbackUrl, payloadKey) =>
                this.triggerVtoSwitchAction(key, entityId, enabled, fallbackUrl, payloadKey),
            onVtoButtonAction: (key, entityId, fallbackUrl) =>
                this.triggerVtoButtonAction(key, entityId, fallbackUrl),
        });
    }

    protected renderCameraArchiveEvents(model: PanelModel): TemplateResult | typeof nothing {
        if (!model.selectedCamera) {
            return nothing;
        }
        const t = createLocalizer(model.language);

        const archiveRecordings = this._smdIvsRecordings;
        const archiveItems = archiveRecordings?.items ?? [];
        const pageCount = pageCountForItems(archiveItems.length, ARCHIVE_PAGE_SIZE);
        const page = boundedPageIndex(this._archivePage, pageCount);

        return renderArchiveRecordings({
            t,
            archiveLoading: this._smdIvsLoading,
            archiveError: this._smdIvsError,
            archiveDate: this._archiveDate,
            archiveEventCode: this._archiveEventCodeFilter,
            archiveEventTypeOptions: localizedArchiveEventTypeOptions(t),
            showEventFilter: true,
            page,
            pageCount,
            visibleItems: slicePage(archiveItems, page, ARCHIVE_PAGE_SIZE),
            isLaunchingPlayback: (recording) => this.isBusy(this.playbackBusyKey(recording)),
            isPlaybackActive: (recording) => this.isPlaybackActive(recording),
            isDownloadingRecording: (recording) =>
                this.isBusy(this.archiveDownloadBusyKey(recording)),
            onSelectArchiveDate: (value) => this.selectArchiveDate(value),
            onSelectArchiveEventType: (eventCode) => this.selectArchiveEventType(eventCode),
            onSelectArchivePage: (nextPage) => this.selectArchivePage(nextPage),
            onLaunchPlayback: (recording) => {
                void this.launchArchivePlayback(model, recording);
            },
            onDownloadRecording: (recording, format) => {
                void this.downloadArchiveRecording(recording, format);
            },
            renderIcon: (icon) => this.renderIcon(icon),
        });
    }

    protected renderArchiveTab(model: PanelModel): TemplateResult | typeof nothing {
        const t = createLocalizer(model.language);
        const archiveSource = this.resolveArchiveSource(model);
        if (!archiveSource && !model.selectedNvr) {
            return nothing;
        }

        const archiveRecordings = this._chunkRecordings;
        const archiveItems = archiveRecordings?.items ?? [];
        const pageCount = pageCountForItems(archiveItems.length, ARCHIVE_PAGE_SIZE);
        const page = boundedPageIndex(this._archivePage, pageCount);

        return renderArchiveRecordings({
            t,
            archiveLoading: this._chunkLoading,
            archiveError: this._chunkError,
            archiveDate: this._archiveDate,
            archiveEventCode: EVENT_FILTER_ALL,
            archiveEventTypeOptions: localizedArchiveEventTypeOptions(t),
            showEventFilter: false,
            page,
            pageCount,
            visibleItems: slicePage(archiveItems, page, ARCHIVE_PAGE_SIZE),
            isLaunchingPlayback: (recording) => this.isBusy(this.playbackBusyKey(recording)),
            isPlaybackActive: (recording) => this.isPlaybackActive(recording),
            isDownloadingRecording: (recording) =>
                this.isBusy(this.archiveDownloadBusyKey(recording)),
            onSelectArchiveDate: (value) => this.selectArchiveDate(value),
            onSelectArchiveEventType: () => undefined,
            onSelectArchivePage: (nextPage) => this.selectArchivePage(nextPage),
            onLaunchPlayback: (recording) => {
                void this.launchArchivePlayback(model, recording);
            },
            onDownloadRecording: (recording, format) => {
                void this.downloadArchiveRecording(recording, format);
            },
            renderIcon: (icon) => this.renderIcon(icon),
        });
    }

    protected renderBridgeMp4Tab(camera: CameraViewModel, t: Localizer): TemplateResult {
        const recordings = this._bridgeRecordings?.items ?? [];
        const pageCount = pageCountForItems(recordings.length, MP4_PAGE_SIZE);
        const page = boundedPageIndex(this._mp4Page, pageCount);

        return renderBridgeRecordings({
            t,
            recordingsLoading: this._bridgeRecordingsLoading,
            recordingsError: this._bridgeRecordingsError,
            recordingsDate: this._archiveDate,
            page,
            pageCount,
            visibleItems: slicePage(recordings, page, MP4_PAGE_SIZE),
            playbackSupported: true,
            isPlaybackActive: (recording) => this.isBridgeRecordingPlaybackActive(recording),
            isDownloadingRecording: (recording) =>
                this.isBusy(bridgeRecordingDownloadActionKey(recording)),
            onSelectDate: (value) => this.selectArchiveDate(value),
            onSelectPage: (nextPage) => this.selectMp4Page(nextPage),
            onPlayRecording: (recording) => {
                this.playBridgeRecording(camera, recording);
            },
            onDownloadRecording: (recording) => {
                this.downloadBridgeRecording(recording);
            },
            renderIcon: (icon) => this.renderIcon(icon),
        });
    }

    protected renderEvents(model: PanelModel): TemplateResult {
        const t = createLocalizer(model.language);
        const pageSize = this._config?.max_events ?? 14;
        const filteredEventFeed = filterTimelineEvents(
            model.eventFeed,
            this.currentEventFilters(),
        );
        const filterOptions = buildTimelineEventFilterOptions(model.eventFeed);
        const historyPageTotal = historyPageCount(filteredEventFeed.length, pageSize);
        const clampedHistoryPage = boundedEventHistoryPage(
            this._eventHistoryPage,
            historyPageTotal,
        );
        const visibleEvents = visibleTimelineEvents(
            filteredEventFeed,
            this._eventViewMode,
            clampedHistoryPage,
            pageSize,
        );
        return renderSurveillancePanelEvents({
            t,
            eventViewMode: this._eventViewMode,
            eventsLoading: this._eventsLoading,
            eventError: this._eventError,
            visibleEvents,
            filteredEventCount: filteredEventFeed.length,
            totalEventCount: model.eventFeed.length,
            historyPageCount: historyPageTotal,
            clampedHistoryPage,
            eventWindowHours: this._eventWindowHours,
            eventWindowOptions: EVENT_WINDOW_OPTIONS,
            selectedFilters: this.currentEventFilters(),
            filterOptions,
            onSelectEventMode: (mode) => {
                const previousMode = this._eventViewMode;
                this._eventViewMode = mode;
                this.requestUpdate("_eventViewMode", previousMode);
            },
            onSelectEventWindow: (hours) => {
                const previousWindow = this._eventWindowHours;
                this._eventWindowHours = hours;
                this.requestUpdate("_eventWindowHours", previousWindow);
            },
            onSelectFilter: (key, value) => {
                if (key === "eventCode") {
                    this.updateEventFilter("_eventCodeFilter", this._eventCodeFilter, value);
                }
            },
            onResetFilters: () => {
                const previousFilters = this.currentEventFilters();
                this.resetEventFilters();
                this.requestUpdate("_eventCodeFilter", previousFilters.eventCode);
            },
            onHistoryPageInput: this.handleHistoryPageInput,
            renderIcon: (icon) => this.renderIcon(icon),
        });
    }
}
