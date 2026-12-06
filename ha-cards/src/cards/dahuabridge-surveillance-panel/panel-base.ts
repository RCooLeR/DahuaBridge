import {LitElement} from "lit";

import {PlaybackLifecycle} from "./playback-lifecycle";
import {SurveillancePanelActions} from "../../components/surveillance-panel-actions";
import {SurveillancePanelRuntime} from "./surveillance-panel-runtime";
import {localizeIntercomError} from "../../components/surveillance-panel-intercom-status";
import type {CameraViewportSource} from "../../components/surveillance-panel-media";
import type {ArchiveRecordingsMode} from "./archive/surveillance-panel-archive-state-model";
import {
    archiveCurrentTimeOfDaySecond,
    todayDateInputValue,
} from "./archive/surveillance-panel-archive-seek-model";
import type {SelectedBridgeRecordingPlaybackState} from "./archive/surveillance-panel-mp4-model";
import type {SelectedNativePlaybackState} from "./archive/surveillance-panel-native-playback-model";
import {DEFAULT_STREAM_VOLUME} from "../../components/surveillance-panel-player-audio-model";
import type {BridgeEvent} from "../../ha/bridge-events";
import type {
    BridgeRecordingClipListModel,
    NvrArchiveSearchResultModel,
} from "../../domain/archive";
import {BridgeIntercomSessionController} from "../../ha/bridge-intercom";
import type {RegistrySnapshot} from "../../ha/registry";
import type {
    PanelSelection,
    SidebarFilter,
} from "../../domain/model";
import type {PanelTodayEventSummaryModel} from "../../domain/event-summary";
import {logCardInfo} from "../../utils/logging";
import type {SurveillancePanelCardConfig} from "../../types/card-config";
import type {HomeAssistant} from "../../types/home-assistant";
import {createLocalizer, resolvePanelLanguage, type Localizer} from "../../localization";
import {
    defaultTimelineEventFilters,
    type DetailTab,
    type EventViewMode,
    parseHistoryPageInput,
} from "./surveillance-panel-state";
import {
    type TimedActionStateOverride,
    type SelectedPlaybackState,
    INITIAL_VTO_MICROPHONE_STATE,
} from "./dahuabridge-surveillance-panel.model";

/** Reactive state, controllers and shared helpers of the surveillance panel; the layers below build on it. */
export abstract class SurveillancePanelBase extends LitElement {
    protected _remoteStreamSyncTimer: number | null = null;
    protected _viewportAudioSyncTimer: number | null = null;
    protected _archiveAbort?: AbortController;
    protected _archiveRequestVersion = 0;
    protected _mp4Abort?: AbortController;
    protected _mp4RequestVersion = 0;
    protected _todayEventSummaryAbort?: AbortController;
    protected _todayEventSummaryRequestVersion = 0;
    protected _todayEventSummaryRefreshedAt = 0;
    protected _todayEventSummaryRefreshTimer: number | null = null;
    protected _suppressNextArchiveRefresh = false;
    protected readonly _playbackLifecycle = new PlaybackLifecycle();
    protected readonly _downloadLifecycles = new Map<string, PlaybackLifecycle>();
    protected _pendingPlaybackBusyKey: string | null = null;
    protected _pendingNativeEntityId: string | null = null;
    protected readonly _nativeServiceQueues = new Map<string, Promise<void>>();

    static properties = {
        hass: {attribute: false},
        _config: {state: true},
        _bridgeEvents: {state: true},
        _registrySnapshot: {state: true},
        _eventsLoading: {state: true},
        _eventError: {state: true},
        _eventHistoryPage: {state: true},
        _eventViewMode: {state: true},
        _eventWindowHours: {state: true},
        _eventCodeFilter: {state: true},
        _archiveEventCodeFilter: {state: true},
        _archiveDate: {state: true},
        _archiveSeekSecond: {state: true},
        _archivePage: {state: true},
        _selection: {state: true},
        _sidebarFilter: {state: true},
        _searchText: {state: true},
        _detailTab: {state: true},
        _ptzAdjusting: {state: true},
        _busyActions: {state: true},
        _errorMessage: {state: true},
        _sidebarOpen: {state: true},
        _inspectorOpen: {state: true},
        _nvrArchiveChannelNumber: {state: true},
        _smdIvsRecordings: {state: true},
        _smdIvsLoading: {state: true},
        _smdIvsError: {state: true},
        _chunkRecordings: {state: true},
        _chunkLoading: {state: true},
        _chunkError: {state: true},
        _archiveRecordingsMode: {state: true},
        _bridgeRecordings: {state: true},
        _bridgeRecordingsLoading: {state: true},
        _bridgeRecordingsError: {state: true},
        _mp4Page: {state: true},
        _todayEventSummary: {state: true},
        _selectedCameraStreamProfile: {state: true},
        _selectedCameraStreamSource: {state: true},
        _selectedPlaybackStreamProfile: {state: true},
        _selectedPlaybackStreamSource: {state: true},
        _selectedCameraAudioMuted: {state: true},
        _selectedCameraVolume: {state: true},
        _overviewCameraAudioMuted: {state: true},
        _selectedVtoStreamProfile: {state: true},
        _selectedVtoStreamSource: {state: true},
        _selectedVtoStreamPlaying: {state: true},
        _selectedVtoMicrophoneState: {state: true},
        _selectedPlayback: {state: true},
        _selectedBridgeRecordingPlayback: {state: true},
        _selectedNativePlayback: {state: true},
        _auxStateOverrides: {state: true},
        _recordingStateOverrides: {state: true},
    } as const;

    hass?: HomeAssistant;

    protected _config?: SurveillancePanelCardConfig;
    protected _bridgeEvents: BridgeEvent[] | null = null;
    protected _registrySnapshot: RegistrySnapshot | null = null;
    protected _eventsLoading = false;
    protected _eventError = "";
    protected _eventHistoryPage = 0;
    protected _eventViewMode: EventViewMode = "recent";
    protected _eventWindowHours = 12;
    protected _eventCodeFilter = defaultTimelineEventFilters().eventCode;
    protected _archiveEventCodeFilter = defaultTimelineEventFilters().eventCode;
    protected _archiveDate = todayDateInputValue();
    protected _archiveSeekSecond = archiveCurrentTimeOfDaySecond();
    protected _archivePage = 0;
    protected _selection: PanelSelection = {kind: "overview"};
    protected _sidebarFilter: SidebarFilter = "all";
    protected _searchText = "";
    protected _detailTab: DetailTab = "overview";
    protected _ptzAdjusting = false;
    protected _busyActions = new Set<string>();
    protected _errorMessage = "";
    protected _sidebarOpen = true;
    protected _inspectorOpen = true;
    protected _nvrArchiveChannelNumber: number | null = null;
    protected _smdIvsRecordings: NvrArchiveSearchResultModel | null = null;
    protected _smdIvsLoading = false;
    protected _smdIvsError = "";
    protected _chunkRecordings: NvrArchiveSearchResultModel | null = null;
    protected _chunkLoading = false;
    protected _chunkError = "";
    protected _archiveRecordingsMode: ArchiveRecordingsMode | null = null;
    protected _bridgeRecordings: BridgeRecordingClipListModel | null = null;
    protected _bridgeRecordingsLoading = false;
    protected _bridgeRecordingsError = "";
    protected _mp4Page = 0;
    protected _todayEventSummary: PanelTodayEventSummaryModel | null = null;
    protected _selectedCameraStreamProfile: string | null = null;
    protected _selectedCameraStreamSource: CameraViewportSource | null = null;
    protected _selectedPlaybackStreamProfile: string | null = null;
    protected _selectedPlaybackStreamSource: CameraViewportSource | null = null;
    protected _selectedCameraAudioMuted = true;
    protected _selectedCameraVolume = DEFAULT_STREAM_VOLUME;
    protected _overviewCameraAudioMuted: Record<string, boolean> = {};
    protected _selectedVtoStreamProfile: string | null = null;
    protected _selectedVtoStreamSource: CameraViewportSource | null = null;
    protected _selectedVtoStreamPlaying = false;
    protected _selectedVtoMicrophoneState = INITIAL_VTO_MICROPHONE_STATE;
    protected _selectedPlayback: SelectedPlaybackState | null = null;
    protected _selectedBridgeRecordingPlayback: SelectedBridgeRecordingPlaybackState | null = null;
    protected _selectedNativePlayback: SelectedNativePlaybackState | null = null;
    protected _auxStateOverrides = new Map<string, TimedActionStateOverride>();
    protected _recordingStateOverrides = new Map<string, TimedActionStateOverride>();
    protected readonly _actions = new SurveillancePanelActions({
        getHass: () => this.hass,
        getBusyActions: () => this._busyActions,
        setBusyActions: (next) => {
            this._busyActions = next;
        },
        setError: (message) => {
            this._errorMessage = message;
        },
    });
    protected readonly _intercomSession = new BridgeIntercomSessionController({
        onChange: (snapshot) => {
            const previousState = this._selectedVtoMicrophoneState;
            this._selectedVtoMicrophoneState = snapshot;
            if (snapshot.error) {
                this._errorMessage = localizeIntercomError(snapshot.error, this.t());
            } else if (this._errorMessage === previousState.error) {
                this._errorMessage = "";
            }
            this.requestUpdate("_selectedVtoMicrophoneState", previousState);
        },
    });
    protected readonly _runtime = new SurveillancePanelRuntime({
        isConnected: () => this.isConnected,
        getHass: () => this.hass,
        getConfig: () => this._config,
        getSelection: () => this._selection,
        getEventWindowHours: () => this._eventWindowHours,
        getRegistrySnapshot: () => this._registrySnapshot,
        setRegistrySnapshot: (snapshot) => {
            this._registrySnapshot = snapshot;
        },
        setBridgeEvents: (events) => {
            this._bridgeEvents = events;
        },
        setEventsLoading: (loading) => {
            this._eventsLoading = loading;
        },
        setEventError: (message) => {
            this._eventError = message;
        },
        requestUpdate: () => {
            this.requestUpdate();
        },
    });

    protected handleSearchInput = (event: Event): void => {
        const target = event.currentTarget as HTMLInputElement;
        const previousSearchText = this._searchText;
        this._searchText = target.value;
        this.requestUpdate("_searchText", previousSearchText);
    };

    protected handleHistoryPageInput = (event: Event): void => {
        const nextPage = parseHistoryPageInput(event);
        if (nextPage === null) {
            return;
        }
        const previousPage = this._eventHistoryPage;
        this._eventHistoryPage = nextPage;
        this.requestUpdate("_eventHistoryPage", previousPage);
    };

    protected logMedia(message: string, details?: Record<string, unknown>): void {
        logCardInfo(message, {
            card: "surveillance-panel",
            selection_kind: this._selection.kind,
            ...details,
        });
    }

    protected isBusy(key: string): boolean {
        return this._actions.isBusy(key);
    }

    protected t(): Localizer {
        return createLocalizer(this.hass ? resolvePanelLanguage(this.hass) : "en");
    }
}
