import {resolveSelectedNvrArchiveCamera} from "./archive/surveillance-panel-archive";
import {
    ARCHIVE_PAGE_SIZE,
    archiveMissingUrlMessage,
    archiveModeForSelection,
    archiveUrlForMode,
    type ArchiveRecordingsMode,
} from "./archive/surveillance-panel-archive-state-model";
import {
    archiveMaxSecondForDate,
    dateRangeForArchiveDay,
    normalizeArchiveDateInput,
} from "./archive/surveillance-panel-archive-seek-model";
import {MP4_PAGE_SIZE} from "./archive/surveillance-panel-mp4-model";
import type {NvrArchiveSearchResultModel} from "../../domain/archive";
import {
    fetchArchiveRecordings,
    fetchBridgeRecordings,
} from "../../ha/bridge-archive";
import {buildNvrEventSummaryUrl, fetchNvrEventSummary,} from "../../ha/bridge-event-summary";
import {
    buildPanelModel,
    type CameraViewModel,
    type PanelModel,
} from "../../domain/model";
import {summarizePanelTodayEvents} from "../../domain/event-summary";
import {redactUrlForLog} from "../../utils/logging";
import {
    boundedEventHistoryPage,
    defaultTimelineEventFilters,
    EVENT_FILTER_ALL,
    filterTimelineEvents,
    historyPageCount,
    type TimelineEventFilters,
} from "./surveillance-panel-state";
import {
    pageCountForItems,
    boundedPageIndex,
} from "./dahuabridge-surveillance-panel.model";
import {SurveillancePanelBase} from "./panel-base";

/** Event filters, archive list selection and the archive, MP4 and today-summary refreshes. */
export abstract class SurveillancePanelArchiveLists extends SurveillancePanelBase {
    protected currentEventFilters(): TimelineEventFilters {
        return {
            eventCode: this._eventCodeFilter,
        };
    }

    protected resetEventFilters(): void {
        const defaults = defaultTimelineEventFilters();
        this._eventCodeFilter = defaults.eventCode;
    }

    protected resetArchiveEventFilter(): void {
        this._archiveEventCodeFilter = defaultTimelineEventFilters().eventCode;
    }

    protected updateEventFilter(
        key: "_eventCodeFilter",
        previousValue: string,
        nextValue: string,
    ): void {
        if (previousValue === nextValue) {
            return;
        }
        this._eventCodeFilter = nextValue;
        this.requestUpdate(key, previousValue);
    }

    protected shouldClampEventHistoryPage(
        changedProperties: Map<PropertyKey, unknown>,
    ): boolean {
        return (
            changedProperties.has("hass") ||
            changedProperties.has("_config") ||
            changedProperties.has("_bridgeEvents") ||
            changedProperties.has("_registrySnapshot") ||
            changedProperties.has("_selection") ||
            changedProperties.has("_eventWindowHours") ||
            changedProperties.has("_eventCodeFilter")
        );
    }

    protected clampEventHistoryPage(): void {
        if (!this.hass || !this._config) {
            return;
        }

        const model = buildPanelModel(
            this.hass,
            this._config,
            this._selection,
            this._bridgeEvents,
            this._eventWindowHours,
            this._registrySnapshot,
        );
        const filteredEventFeed = filterTimelineEvents(
            model.eventFeed,
            this.currentEventFilters(),
        );
        const pageCount = historyPageCount(
            filteredEventFeed.length,
            this._config.max_events ?? 14,
        );
        const nextPage = boundedEventHistoryPage(this._eventHistoryPage, pageCount);
        if (nextPage === this._eventHistoryPage) {
            return;
        }

        const previousPage = this._eventHistoryPage;
        this._eventHistoryPage = nextPage;
        this.requestUpdate("_eventHistoryPage", previousPage);
    }

    protected selectArchiveEventType(eventCode: string): void {
        if (eventCode === this._archiveEventCodeFilter) {
            return;
        }
        const previousEventCode = this._archiveEventCodeFilter;
        this._archiveEventCodeFilter = eventCode;
        this._archivePage = 0;
        this.requestUpdate("_archiveEventCodeFilter", previousEventCode);
    }

    protected selectArchiveDate(value: string): void {
        const nextDate = normalizeArchiveDateInput(value);
        if (nextDate === this._archiveDate) {
            return;
        }
        const previousDate = this._archiveDate;
        this._archiveDate = nextDate;
        this._archiveSeekSecond = Math.min(
            this._archiveSeekSecond,
            archiveMaxSecondForDate(nextDate),
        );
        this._archivePage = 0;
        this._mp4Page = 0;
        this.clearArchiveListState();
        this.requestUpdate("_archiveDate", previousDate);
    }

    protected selectArchivePage(page: number): void {
        const archiveRecordings =
            this._detailTab === "events" ? this._smdIvsRecordings : this._chunkRecordings;
        const pageCount = pageCountForItems(archiveRecordings?.items.length ?? 0, ARCHIVE_PAGE_SIZE);
        const nextPage = boundedPageIndex(page, pageCount);
        if (nextPage === this._archivePage) {
            return;
        }
        const previousPage = this._archivePage;
        this._archivePage = nextPage;
        this.requestUpdate("_archivePage", previousPage);
    }

    protected selectMp4Page(page: number): void {
        const pageCount = pageCountForItems(this._bridgeRecordings?.items.length ?? 0, MP4_PAGE_SIZE);
        const nextPage = boundedPageIndex(page, pageCount);
        if (nextPage === this._mp4Page) {
            return;
        }
        const previousPage = this._mp4Page;
        this._mp4Page = nextPage;
        this.requestUpdate("_mp4Page", previousPage);
    }

    protected shouldRefreshArchiveRecordings(
        changedProperties: Map<PropertyKey, unknown>,
    ): boolean {
        const shouldRefresh =
            changedProperties.has("_selection") ||
            changedProperties.has("_config") ||
            changedProperties.has("_detailTab") ||
            changedProperties.has("_archiveDate") ||
            changedProperties.has("_archiveEventCodeFilter") ||
            changedProperties.has("_nvrArchiveChannelNumber");
        if (!shouldRefresh) {
            return false;
        }
        if (this._suppressNextArchiveRefresh) {
            this._suppressNextArchiveRefresh = false;
            return false;
        }
        return true;
    }

    protected suppressNextArchiveRefresh(): void {
        this._suppressNextArchiveRefresh = true;
        window.setTimeout(() => {
            this._suppressNextArchiveRefresh = false;
        }, 0);
    }

    protected clearArchiveListState(): void {
        const hadArchiveState =
            this._smdIvsRecordings !== null ||
            this._smdIvsLoading ||
            this._smdIvsError !== "" ||
            this._chunkRecordings !== null ||
            this._chunkLoading ||
            this._chunkError !== "" ||
            this._archiveRecordingsMode !== null;
        this._smdIvsRecordings = null;
        this._smdIvsLoading = false;
        this._smdIvsError = "";
        this._chunkRecordings = null;
        this._chunkLoading = false;
        this._chunkError = "";
        this._archiveRecordingsMode = null;
        if (hadArchiveState) {
            this.requestUpdate();
        }
    }

    protected setArchiveListState(
        mode: ArchiveRecordingsMode,
        state: {
            recordings?: NvrArchiveSearchResultModel | null;
            loading?: boolean;
            error?: string;
        },
    ): void {
        let changed = false;
        if (mode === "events") {
            if ("recordings" in state) {
                const nextRecordings = state.recordings ?? null;
                changed ||= this._smdIvsRecordings !== nextRecordings;
                this._smdIvsRecordings = nextRecordings;
            }
            if (typeof state.loading === "boolean") {
                changed ||= this._smdIvsLoading !== state.loading;
                this._smdIvsLoading = state.loading;
            }
            if (typeof state.error === "string") {
                changed ||= this._smdIvsError !== state.error;
                this._smdIvsError = state.error;
            }
            if (changed) {
                this.requestUpdate();
            }
            return;
        }

        if ("recordings" in state) {
            const nextRecordings = state.recordings ?? null;
            changed ||= this._chunkRecordings !== nextRecordings;
            this._chunkRecordings = nextRecordings;
        }
        if (typeof state.loading === "boolean") {
            changed ||= this._chunkLoading !== state.loading;
            this._chunkLoading = state.loading;
        }
        if (typeof state.error === "string") {
            changed ||= this._chunkError !== state.error;
            this._chunkError = state.error;
        }
        if (changed) {
            this.requestUpdate();
        }
    }

    protected async refreshArchiveRecordings(): Promise<void> {
        if (!this.hass || !this._config) {
            this.cancelArchiveRefresh();
            this.clearArchiveListState();
            return;
        }

        if (this._selection.kind !== "camera" && this._selection.kind !== "nvr") {
            this.cancelArchiveRefresh();
            this.clearArchiveListState();
            return;
        }

        if (
            this._selection.kind === "camera" &&
            this._detailTab !== "events" &&
            this._detailTab !== "recordings"
        ) {
            this.cancelArchiveRefresh();
            return;
        }

        const model = buildPanelModel(
            this.hass,
            this._config,
            this._selection,
            this._bridgeEvents,
            this._eventWindowHours,
            this._registrySnapshot,
        );
        const archiveSource =
            this._selection.kind === "camera"
                ? model.selectedCamera ?? null
                : (() => {
                    const resolvedArchiveCamera = resolveSelectedNvrArchiveCamera(
                        model,
                        this._nvrArchiveChannelNumber,
                    );
                    this._nvrArchiveChannelNumber = resolvedArchiveCamera.nextChannelNumber;
                    return resolvedArchiveCamera.camera;
                })();
        const archiveMode = archiveModeForSelection(this._selection.kind, this._detailTab);
        const eventOnly = archiveMode === "events";
        const archiveSearchUrl = archiveUrlForMode(archiveSource, archiveMode);
        if (!archiveSource?.archive || !archiveSearchUrl || archiveSource.archive.channel === null) {
            this.cancelArchiveRefresh();
            this._archiveRecordingsMode = archiveMode;
            this.setArchiveListState(archiveMode, {
                recordings: null,
                loading: false,
                error: archiveMissingUrlMessage(archiveMode, this.t()),
            });
            return;
        }

        this.cancelArchiveRefresh();
        const controller = new AbortController();
        this._archiveAbort = controller;
        const requestVersion = ++this._archiveRequestVersion;
        this._archiveRecordingsMode = archiveMode;
        this.setArchiveListState(archiveMode, {
            recordings: null,
            loading: true,
            error: "",
        });
        const {startTime, endTime} = dateRangeForArchiveDay(this._archiveDate);
        const eventCode =
            this._selection.kind === "camera" && this._detailTab === "events"
                ? this._archiveEventCodeFilter
                : EVENT_FILTER_ALL;

        try {
            this.logMedia("card panel archive recordings refresh started", {
                device_id: archiveSource.deviceId,
                channel: archiveSource.archive.channel,
                start_time: startTime,
                end_time: endTime,
                event_code: eventCode,
                event_only: eventOnly,
                archive_mode: archiveMode,
                url: redactUrlForLog(archiveSearchUrl),
            });
            const recordings = await fetchArchiveRecordings(
                archiveSearchUrl,
                {
                    channel: archiveSource.archive.channel,
                    startTime,
                    endTime,
                    limit: archiveSource.archive.defaultLimit,
                    eventCode,
                    eventOnly,
                    dbOnly: eventOnly,
                },
                controller.signal,
            );
            if (
                controller.signal.aborted ||
                this._archiveAbort !== controller ||
                requestVersion !== this._archiveRequestVersion
            ) {
                return;
            }

            this.setArchiveListState(archiveMode, {
                recordings,
                error: "",
            });
            this.logMedia("card panel archive recordings refresh completed", {
                device_id: archiveSource.deviceId,
                channel: archiveSource.archive.channel,
                count: recordings.items.length,
                archive_mode: archiveMode,
            });
        } catch (error) {
            if (
                controller.signal.aborted ||
                this._archiveAbort !== controller ||
                requestVersion !== this._archiveRequestVersion
            ) {
                return;
            }
            const archiveError =
                error instanceof Error ? error.message : this.t()("error.archiveRequestFailed");
            this.setArchiveListState(archiveMode, {
                recordings: null,
                error: archiveError,
            });
            this.logMedia("card panel archive recordings refresh failed", {
                device_id: archiveSource.deviceId,
                channel: archiveSource.archive.channel,
                error: archiveError,
            });
        } finally {
            if (
                this._archiveAbort === controller &&
                requestVersion === this._archiveRequestVersion
            ) {
                this._archiveAbort = undefined;
                this._archiveRecordingsMode = null;
                this.setArchiveListState(archiveMode, {loading: false});
            }
        }
    }

    protected cancelArchiveRefresh(): void {
        this._archiveAbort?.abort();
        this._archiveAbort = undefined;
    }

    protected async refreshBridgeRecordings(): Promise<void> {
        if (!this.hass || !this._config) {
            this.cancelMp4Refresh();
            this._bridgeRecordings = null;
            this._bridgeRecordingsLoading = false;
            this._bridgeRecordingsError = "";
            return;
        }

        if (this._selection.kind !== "camera") {
            this.cancelMp4Refresh();
            this._bridgeRecordings = null;
            this._bridgeRecordingsLoading = false;
            this._bridgeRecordingsError = "";
            return;
        }

        if (this._detailTab !== "mp4") {
            this.cancelMp4Refresh();
            return;
        }

        const model = buildPanelModel(
            this.hass,
            this._config,
            this._selection,
            this._bridgeEvents,
            this._eventWindowHours,
            this._registrySnapshot,
        );
        const camera = model.selectedCamera ?? null;
        if (!camera?.recordingsUrl) {
            this.cancelMp4Refresh();
            this._bridgeRecordings = null;
            this._bridgeRecordingsLoading = false;
            this._bridgeRecordingsError = "";
            return;
        }

        this.cancelMp4Refresh();
        const controller = new AbortController();
        this._mp4Abort = controller;
        const requestVersion = ++this._mp4RequestVersion;
        this._bridgeRecordings = null;
        this._bridgeRecordingsLoading = true;
        this._bridgeRecordingsError = "";
        const {startTime, endTime} = dateRangeForArchiveDay(this._archiveDate);

        try {
            this.logMedia("card panel bridge recordings refresh started", {
                device_id: camera.deviceId,
                start_time: startTime,
                end_time: endTime,
            });
            const recordings = await fetchBridgeRecordings(
                camera.recordingsUrl,
                {
                    startTime,
                    endTime,
                    limit: Math.max(camera.archive?.defaultLimit ?? 0, 100),
                },
                controller.signal,
            );
            const filteredItems = recordings.items.filter(
                (item) => !item.streamId.trim().toLowerCase().startsWith("nvr_export_"),
            );
            if (
                controller.signal.aborted ||
                this._mp4Abort !== controller ||
                requestVersion !== this._mp4RequestVersion
            ) {
                return;
            }
            this._bridgeRecordings = {
                ...recordings,
                returnedCount: filteredItems.length,
                items: filteredItems,
            };
            this._bridgeRecordingsError = "";
            this.logMedia("card panel bridge recordings refresh completed", {
                device_id: camera.deviceId,
                count: filteredItems.length,
            });
        } catch (error) {
            if (
                controller.signal.aborted ||
                this._mp4Abort !== controller ||
                requestVersion !== this._mp4RequestVersion
            ) {
                return;
            }
            this._bridgeRecordings = null;
            this._bridgeRecordingsError =
                error instanceof Error ? error.message : this.t()("error.bridgeMp4RequestFailed");
            this.logMedia("card panel bridge recordings refresh failed", {
                device_id: camera.deviceId,
                error: this._bridgeRecordingsError,
            });
        } finally {
            if (this._mp4Abort === controller && requestVersion === this._mp4RequestVersion) {
                this._mp4Abort = undefined;
                this._bridgeRecordingsLoading = false;
            }
        }
    }

    protected cancelMp4Refresh(): void {
        this._mp4Abort?.abort();
        this._mp4Abort = undefined;
    }

    protected shouldRefreshTodayEventSummary(
        changedProperties: Map<PropertyKey, unknown>,
    ): boolean {
        if (!this.hass || !this._config) {
            return false;
        }

        if (changedProperties.has("_config")) {
            return true;
        }
        if (changedProperties.has("hass") && !this._todayEventSummary) {
            return true;
        }
        if (!this._todayEventSummary) {
            return true;
        }
        if (!changedProperties.has("_bridgeEvents")) {
            return false;
        }
        return Date.now() - this._todayEventSummaryRefreshedAt >= 60_000;
    }

    protected async refreshTodayEventSummary(): Promise<void> {
        if (!this.hass || !this._config) {
            this.cancelTodayEventSummaryRefresh();
            this._todayEventSummary = null;
            return;
        }

        const baseModel = buildPanelModel(
            this.hass,
            this._config,
            this._selection,
            this._bridgeEvents,
            this._eventWindowHours,
            this._registrySnapshot,
            this._todayEventSummary,
        );
        if (baseModel.nvrs.length === 0) {
            this.cancelTodayEventSummaryRefresh();
            this._todayEventSummary = null;
            this._todayEventSummaryRefreshedAt = Date.now();
            return;
        }

        this.cancelTodayEventSummaryRefresh();
        const controller = new AbortController();
        this._todayEventSummaryAbort = controller;
        const requestVersion = ++this._todayEventSummaryRequestVersion;
        const endTime = new Date();
        const startTime = new Date(endTime.getTime() - (24 * 60 * 60 * 1000));

        try {
            const summaries = await Promise.all(
                baseModel.nvrs.flatMap((nvr) => {
                    const summaryUrl = buildNvrEventSummaryUrl(nvr.bridgeBaseUrl, nvr.deviceId);
                    if (!summaryUrl) {
                        return [];
                    }
                    return [
                        fetchNvrEventSummary(
                            summaryUrl,
                            {
                                startTime: startTime.toISOString(),
                                endTime: endTime.toISOString(),
                                eventCode: "all",
                            },
                            controller.signal,
                        ),
                    ];
                }),
            );
            if (
                controller.signal.aborted ||
                this._todayEventSummaryAbort !== controller ||
                requestVersion !== this._todayEventSummaryRequestVersion
            ) {
                return;
            }
            this._todayEventSummary = summarizePanelTodayEvents(
                startTime.toISOString(),
                endTime.toISOString(),
                summaries,
            );
        } catch {
            if (
                controller.signal.aborted ||
                this._todayEventSummaryAbort !== controller ||
                requestVersion !== this._todayEventSummaryRequestVersion
            ) {
                return;
            }
        } finally {
            if (
                this._todayEventSummaryAbort === controller &&
                requestVersion === this._todayEventSummaryRequestVersion
            ) {
                this._todayEventSummaryAbort = undefined;
                this._todayEventSummaryRefreshedAt = Date.now();
                this._todayEventSummaryRefreshTimer = window.setTimeout(() => {
                    this._todayEventSummaryRefreshTimer = null;
                    void this.refreshTodayEventSummary();
                }, 60_000);
            }
        }
    }

    protected cancelTodayEventSummaryRefresh(): void {
        this._todayEventSummaryAbort?.abort();
        this._todayEventSummaryAbort = undefined;
        if (this._todayEventSummaryRefreshTimer !== null) {
            window.clearTimeout(this._todayEventSummaryRefreshTimer);
            this._todayEventSummaryRefreshTimer = null;
        }
    }

    protected resolveArchiveSource(model: PanelModel): CameraViewModel | null {
        if (this._selection.kind === "camera") {
            return model.selectedCamera ?? null;
        }
        if (this._selection.kind !== "nvr") {
            return null;
        }
        return resolveSelectedNvrArchiveCamera(model, this._nvrArchiveChannelNumber).camera;
    }
}
