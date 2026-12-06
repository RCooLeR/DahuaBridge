import type {TemplateResult} from "lit";
import {html} from "lit";

import {registerCustomCard} from "../../register-card";

import {createSurveillancePanelStubConfig} from "./card-stub-config";
import {surveillancePanelStyles} from "./dahuabridge-surveillance-panel.styles";
import {
    archiveCurrentTimeOfDaySecond,
    todayDateInputValue,
} from "./archive/surveillance-panel-archive-seek-model";
import {DEFAULT_STREAM_VOLUME} from "../../components/surveillance-panel-player-audio-model";
import {buildPanelModel} from "../../domain/model";
import {parseConfig, type SurveillancePanelCardConfig} from "../../types/card-config";
import type {LovelaceCard, LovelaceCardConfig} from "../../types/home-assistant";
import {createLocalizer} from "../../localization";
import {defaultTimelineEventFilters} from "./surveillance-panel-state";
import {INITIAL_VTO_MICROPHONE_STATE} from "./dahuabridge-surveillance-panel.model";
import {SurveillancePanelView} from "./panel-view";

export class DahuaBridgeSurveillancePanelCard
    extends SurveillancePanelView
    implements LovelaceCard {
    static async getConfigElement(): Promise<HTMLElement> {
        await import("./surveillance-panel-card-editor");
        return document.createElement("dahuabridge-surveillance-panel-editor");
    }

    static getStubConfig(): SurveillancePanelCardConfig {
        return createSurveillancePanelStubConfig();
    }

    static styles = surveillancePanelStyles;

    setConfig(config: LovelaceCardConfig): void {
        this.cancelPendingPlayback();
        void this.clearCameraNativePlaybackSource(this._selectedNativePlayback?.cameraEntityId ?? null);
        this.cancelArchiveRefresh();
        this.cancelMp4Refresh();
        this.cancelTodayEventSummaryRefresh();
        this._config = parseConfig(config);
        this._bridgeEvents = null;
        this._eventsLoading = false;
        this._eventError = "";
        this._eventHistoryPage = 0;
        this._eventViewMode = "recent";
        this._eventWindowHours = this._config.event_lookback_hours ?? 12;
        this.resetEventFilters();
        this._archiveEventCodeFilter = defaultTimelineEventFilters().eventCode;
        this._archiveDate = todayDateInputValue();
        this._archiveSeekSecond = archiveCurrentTimeOfDaySecond();
        this._archivePage = 0;
        this._selection = {kind: "overview"};
        this._detailTab = "overview";
        this._ptzAdjusting = false;
        this._errorMessage = "";
        this._nvrArchiveChannelNumber = null;
        this._smdIvsRecordings = null;
        this._smdIvsLoading = false;
        this._smdIvsError = "";
        this._chunkRecordings = null;
        this._chunkLoading = false;
        this._chunkError = "";
        this._archiveRecordingsMode = null;
        this._bridgeRecordings = null;
        this._bridgeRecordingsLoading = false;
        this._bridgeRecordingsError = "";
        this._mp4Page = 0;
        this._todayEventSummary = null;
        this._todayEventSummaryRefreshedAt = 0;
        this._selectedCameraStreamProfile = null;
        this._selectedCameraStreamSource = null;
        this._selectedPlaybackStreamProfile = null;
        this._selectedPlaybackStreamSource = null;
        this._selectedCameraAudioMuted = true;
        this._selectedCameraVolume = DEFAULT_STREAM_VOLUME;
        this._overviewCameraAudioMuted = {};
        this._selectedVtoStreamProfile = null;
        this._selectedVtoStreamSource = null;
        this._selectedVtoStreamPlaying = false;
        this._selectedVtoMicrophoneState = INITIAL_VTO_MICROPHONE_STATE;
        this._selectedPlayback = null;
        this._selectedBridgeRecordingPlayback = null;
        this._selectedNativePlayback = null;
        void this.stopSelectedVtoMicrophone();
        this._auxStateOverrides = new Map();
        this._recordingStateOverrides = new Map();
    }

    connectedCallback(): void {
        super.connectedCallback();
        this._runtime.connected();
    }

    disconnectedCallback(): void {
        this.cancelPendingPlayback();
        if (this._remoteStreamSyncTimer !== null) {
            window.clearTimeout(this._remoteStreamSyncTimer);
            this._remoteStreamSyncTimer = null;
        }
        if (this._viewportAudioSyncTimer !== null) {
            window.clearTimeout(this._viewportAudioSyncTimer);
            this._viewportAudioSyncTimer = null;
        }
        this.cancelArchiveRefresh();
        this.cancelMp4Refresh();
        this.cancelTodayEventSummaryRefresh();
        void this.clearCameraNativePlaybackSource(this._selectedNativePlayback?.cameraEntityId ?? null);
        void this.stopSelectedVtoMicrophone();
        this._runtime.disconnected();
        super.disconnectedCallback();
    }

    protected updated(changedProperties: Map<PropertyKey, unknown>): void {
        if (changedProperties.has("hass")) {
            this._runtime.handleHassChanged();
        }
        if (
            changedProperties.has("_config") ||
            changedProperties.has("_eventWindowHours") ||
            changedProperties.has("_selection") ||
            (changedProperties.has("hass") && this._runtime.needsPollingRestartAfterHassChange())
        ) {
            this._runtime.handleEventContextChanged();
        }
        if (this.shouldRefreshArchiveRecordings(changedProperties)) {
            void this.refreshArchiveRecordings();
        }
        if (
            changedProperties.has("_selection") ||
            changedProperties.has("_config") ||
            changedProperties.has("_detailTab") ||
            changedProperties.has("_archiveDate")
        ) {
            void this.refreshBridgeRecordings();
        }
        if (this.shouldRefreshTodayEventSummary(changedProperties)) {
            void this.refreshTodayEventSummary();
        }
        if (this.shouldClampEventHistoryPage(changedProperties)) {
            this.clampEventHistoryPage();
        }

        if (this.shouldSyncMediaAfterUpdate(changedProperties)) {
            this.scheduleRemoteStreamStyleSync();
            this.scheduleViewportAudioSync();
        }
        this.maybeStartSelectedVtoVideo(changedProperties);
    }

    getCardSize(): number {
        return 20;
    }

    render(): TemplateResult {
        if (!this._config) {
            const t = createLocalizer("en");
            return html`
                <ha-card>
                    <div class="empty-state">${t("panel.configMissing")}</div>
                </ha-card>`;
        }

        if (!this.hass) {
            const t = createLocalizer("en");
            return html`
                <ha-card>
                    <div class="empty-state">${t("panel.hassMissing")}</div>
                </ha-card>`;
        }

        const model = buildPanelModel(
            this.hass,
            this._config,
            this._selection,
            this._bridgeEvents,
            this._eventWindowHours,
            this._registrySnapshot,
            this._todayEventSummary,
        );
        const showInspector =
            this._inspectorOpen &&
            (model.selectedCamera !== undefined ||
                model.selectedNvr !== undefined ||
                model.selectedVto !== undefined);

        return html`
            <ha-card>
                <div
                        class="shell ${this._sidebarOpen ? "" : "sidebar-collapsed"} ${showInspector
                                ? ""
                                : "inspector-collapsed"}"
                >
                    ${this.renderSidebar(model)}
                    ${this.renderHeader(model)}
                    ${this.renderMain(model)}
                    ${this.renderInspector(model)}
                </div>
            </ha-card>
        `;
    }
}

registerCustomCard(
    customElements,
    window,
    "dahuabridge-surveillance-panel",
    DahuaBridgeSurveillancePanelCard,
    {
    type: "dahuabridge-surveillance-panel",
    name: "DahuaBridge Surveillance Panel",
    description: "Full-panel surveillance dashboard for DahuaBridge devices.",
    preview: true,
    },
);
