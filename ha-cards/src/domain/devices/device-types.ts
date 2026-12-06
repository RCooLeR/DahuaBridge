import type { HassEntity } from "../../types/home-assistant";
import type { CameraArchiveCapabilities } from "../archive";
import type { CameraAuxCapabilities } from "../camera-aux";

// Device, capability and topology models the cards build from Home Assistant entities.

export type BridgeDeviceKind =
  | "nvr"
  | "nvr_channel"
  | "nvr_disk"
  | "ipc"
  | "vto"
  | "vto_lock"
  | "vto_alarm";

export type VtoCallState = "idle" | "ringing" | "active" | "offline";

export interface BridgeFeatureTarget {
  key: string | null;
  label: string | null;
  url: string | null;
}

export interface BridgeFeatureSummary {
  key: string | null;
  label: string | null;
  group: string | null;
  kind: string | null;
  url: string | null;
  supported: boolean;
  parameterKey: string | null;
  parameterValue: string | null;
  commands: string[];
  actions: string[];
  targets: BridgeFeatureTarget[];
  allowedValues: number[];
  minValue: number | null;
  maxValue: number | null;
  stepValue: number | null;
  currentValue: number | null;
  active: boolean | null;
  currentText: string | null;
}

export interface BridgeCaptureSummary {
  snapshotUrl: string | null;
  recordingActive: boolean;
  startRecordingUrl: string | null;
  stopRecordingUrl: string | null;
  recordingsUrl: string | null;
  activeClipId: string | null;
  activeClipDownloadUrl: string | null;
}

export interface BridgePtzControlSummary {
  url: string | null;
  supported: boolean;
  pan: boolean;
  tilt: boolean;
  zoom: boolean;
  focus: boolean;
  moveRelatively: boolean;
  autoScan: boolean;
  preset: boolean;
  pattern: boolean;
  tour: boolean;
  commands: string[];
}

export interface BridgeAuxControlSummary {
  url: string | null;
  supported: boolean;
  outputs: string[];
  features: string[];
}

export interface BridgeAudioControlSummary {
  supported: boolean;
  playbackSupported: boolean;
  playbackSiren: boolean;
  playbackQuickReply: boolean;
  playbackFormats: string[];
  playbackFileCount: number | null;
}

export interface BridgeRecordingControlSummary {
  url: string | null;
  supported: boolean;
  active: boolean;
  mode: string | null;
}

export interface BridgeControlsSummary {
  ptz: BridgePtzControlSummary | null;
  aux: BridgeAuxControlSummary | null;
  audio: BridgeAudioControlSummary | null;
  recording: BridgeRecordingControlSummary | null;
  validationNotes: string[];
}

export interface BridgeIntercomSummary {
  callState: string | null;
  lastRingAt: string | null;
  lastCallStartedAt: string | null;
  lastCallEndedAt: string | null;
  lastCallSource: string | null;
  lastCallDurationSeconds: number | null;
  answerUrl: string | null;
  hangupUrl: string | null;
  bridgeSessionResetUrl: string | null;
  lockUrls: string[];
  externalUplinkEnableUrl: string | null;
  externalUplinkDisableUrl: string | null;
  recordingUrl: string | null;
  bridgeSessionActive: boolean;
  bridgeSessionCount: number | null;
  externalUplinkEnabled: boolean;
  bridgeUplinkActive: boolean;
  bridgeUplinkCodec: string | null;
  bridgeUplinkPackets: number | null;
  bridgeForwardedPackets: number | null;
  bridgeForwardErrors: number | null;
  supportsHangup: boolean;
  supportsBridgeSessionReset: boolean;
  supportsUnlock: boolean;
  supportsBrowserMicrophone: boolean;
  supportsBridgeAudioUplink: boolean;
  supportsBridgeAudioOutput: boolean;
  supportsExternalAudioExport: boolean;
  configuredExternalUplinkTargetCount: number | null;
  supportsVtoCallAnswer: boolean;
  supportsVtoRecordingControl: boolean;
  supportsVtoTalkback: boolean;
  supportsFullCallAcceptance: boolean;
  autoRecordEnabled: boolean;
  autoRecordTimeSeconds: number | null;
  validationNotes: string[];
}

export interface BridgeDetectionState {
  motion: boolean;
  human: boolean;
  vehicle: boolean;
  tripwire: boolean;
  intrusion: boolean;
}

export interface BridgeMediaModel {
  streamAvailable: boolean;
  liveSource?: BridgeLiveSourceModel;
  streamSource: string | null;
  snapshotUrl: string | null;
  capture: BridgeCaptureSummary | null;
  previewUrl: string | null;
  localIntercomUrl: string | null;
  onvifStreamUrl: string | null;
  onvifSnapshotUrl: string | null;
  recommendedProfile: string | null;
  recommendedHaIntegration: string | null;
  preferredVideoProfile: string | null;
  preferredVideoSource: string | null;
  resolution: string;
  codec: string;
  frameRate: string;
  bitrate: string;
  profile: string;
  audioCodec: string;
  profiles: Record<string, BridgeStreamProfileModel>;
}

export interface BridgeStreamProfileModel {
  name: string;
  streamUrl: string | null;
  recorderStreamUrl?: string | null;
  localMjpegUrl: string | null;
  localHlsUrl: string | null;
  localDashUrl: string | null;
  localWebRtcUrl: string | null;
  subtype: number | null;
  rtspTransport: string | null;
  frameRate: number | null;
  sourceWidth: number | null;
  sourceHeight: number | null;
  useWallclockAsTimestamps: boolean;
  recommended: boolean;
}

export interface BridgeLiveSourceModel {
  source: "nvr" | "camera";
  preferredSource?: "nvr" | "camera";
  fallbackReason?: string | null;
  defaultSource?: "nvr" | "camera";
  overrideSource?: "" | "nvr" | "camera";
  cameraAvailable: boolean;
  cameraUnavailableReason: string | null;
  url: string | null;
}

export type LiveSourceSelection = "default" | "nvr" | "camera";

export interface BridgeDeviceMetadataModel {
  manufacturer: string | null;
  model: string | null;
  serial: string | null;
  firmware: string | null;
  buildDate: string | null;
}

export interface BridgeCatalogHintsModel {
  recommendedProfile: string | null;
  recommendedHaIntegration: string | null;
  recommendedHaReason: string | null;
}

export interface BridgeOnvifModel {
  h264Available: boolean | null;
  profileName: string | null;
  profileToken: string | null;
}

export interface BridgeDeviceDiagnosticsModel {
  channel: number | null;
  channelCount: number | null;
  diskCount: number | null;
  lockCount: number | null;
  totalBytes: number | null;
  usedBytes: number | null;
  freeBytes: number | null;
  usedPercent: number | null;
  mainCodec: string | null;
  mainResolution: string | null;
  subCodec: string | null;
  subResolution: string | null;
  audioCodec: string | null;
  nvrConfigWritable: boolean | null;
  nvrConfigReason: string | null;
  directIPCConfigured: boolean | null;
  directIPCConfiguredIP: string | null;
  directIPCIP: string | null;
  directIPCModel: string | null;
  catalog: BridgeCatalogHintsModel;
  onvif: BridgeOnvifModel;
}

export interface CameraAudioPlaybackCapabilities {
  supported: boolean;
  siren: boolean;
  quickReply: boolean;
  formats: string[];
  fileCount: number | null;
}

export interface CameraAudioCapabilities {
  supported: boolean;
  playback: CameraAudioPlaybackCapabilities;
}

export interface CameraCapabilityModel {
  archive: CameraArchiveCapabilities;
  ptz: BridgePtzControlSummary | null;
  aux: CameraAuxCapabilities | null;
  recording: BridgeRecordingControlSummary | null;
  audio: CameraAudioCapabilities;
  validationNotes: string[];
}

export interface VtoCapabilityModel {
  answerSupported: boolean;
  hangupSupported: boolean;
  unlockSupported: boolean;
  resetSupported: boolean;
  browserMicrophoneSupported: boolean;
  bridgeAudioUplinkSupported: boolean;
  bridgeAudioOutputSupported: boolean;
  externalAudioExportSupported: boolean;
  recordingSupported: boolean;
  talkbackSupported: boolean;
  fullCallAcceptanceSupported: boolean;
  resetUrl: string | null;
  enableExternalUplinkUrl: string | null;
  disableExternalUplinkUrl: string | null;
  validationNotes: string[];
}

export interface BridgeDeviceBase {
  kind: BridgeDeviceKind;
  deviceId: string;
  rootDeviceId: string;
  haDeviceId: string | null;
  haParentDeviceId: string | null;
  label: string;
  roomLabel: string;
  online: boolean;
  bridgeBaseUrl: string | null;
  eventsUrl: string | null;
  metadata: BridgeDeviceMetadataModel;
  diagnostics: BridgeDeviceDiagnosticsModel;
}

export interface BridgeCameraDeviceBase extends BridgeDeviceBase {
  cameraEntityId: string;
  cameraEntity?: HassEntity;
  media: BridgeMediaModel;
  controls: BridgeControlsSummary | null;
  features: BridgeFeatureSummary[];
  capabilities: CameraCapabilityModel;
}

export interface NvrChannelModel extends BridgeCameraDeviceBase {
  kind: "nvr_channel";
  channelNumber: number | null;
  detections: BridgeDetectionState;
}

export interface IpcModel extends BridgeCameraDeviceBase {
  kind: "ipc";
  detections: BridgeDetectionState;
}

export interface NvrDriveModel extends BridgeDeviceBase {
  kind: "nvr_disk";
  slot: number | null;
  stateText: string | null;
  totalBytes: number | null;
  usedBytes: number | null;
  usedPercent: number | null;
  healthy: boolean;
}

export interface NvrModel extends BridgeDeviceBase {
  kind: "nvr";
  channels: NvrChannelModel[];
  childChannels: NvrChannelModel[];
  roomGroups: NvrRoomGroupModel[];
  drives: NvrDriveModel[];
  childDrives: NvrDriveModel[];
  storageUsedPercent: number | null;
  totalBytes: number | null;
  healthy: boolean;
  recordingActive: boolean;
}

export interface VtoLockModel extends BridgeDeviceBase {
  kind: "vto_lock";
  slot: number | null;
  stateText: string | null;
  sensorEnabled: boolean;
  lockMode: string | null;
  unlockHoldInterval: string | null;
  unlockButtonEntityId: string;
  unlockActionUrl: string | null;
  hasUnlockButtonEntity: boolean;
}

export interface VtoAlarmModel extends BridgeDeviceBase {
  kind: "vto_alarm";
  slot: number | null;
  active: boolean;
  enabled: boolean;
  senseMethod: string | null;
}

export type VtoSubDeviceModel = VtoLockModel | VtoAlarmModel;

export interface VtoModel extends BridgeCameraDeviceBase {
  kind: "vto";
  doorbell: boolean;
  callActive: boolean;
  accessActive: boolean;
  tamper: boolean;
  callState: VtoCallState;
  callStateText: string;
  lastCallSource: string;
  lastCallStartedAt: string;
  lastCallEndedAt: string;
  lastCallDurationSeconds: number | null;
  autoRecordEnabled: boolean;
  intercom: BridgeIntercomSummary | null;
  answerButtonEntityId: string;
  hasAnswerButtonEntity: boolean;
  hangupButtonEntityId: string;
  hasHangupButtonEntity: boolean;
  autoRecordEntityId: string;
  hasAutoRecordEntity: boolean;
  lockCount: number;
  vtoCapabilities: VtoCapabilityModel;
  locks: VtoLockModel[];
  alarms: VtoAlarmModel[];
  subDevices: VtoSubDeviceModel[];
}

export type CameraDeviceModel = NvrChannelModel | IpcModel;

export interface NvrRoomGroupModel {
  id: string;
  label: string;
  nvrDeviceId: string;
  channels: NvrChannelModel[];
  onlineCount: number;
  alertCount: number;
}

export interface SiteRoomGroupModel {
  id: string;
  label: string;
  cameras: CameraDeviceModel[];
  nvrChannels: NvrChannelModel[];
  ipcs: IpcModel[];
  vtos: VtoModel[];
}

export interface BridgeTopologyModel {
  cameras: CameraDeviceModel[];
  nvrs: NvrModel[];
  ipcs: IpcModel[];
  vtos: VtoModel[];
  roomGroups: SiteRoomGroupModel[];
}
