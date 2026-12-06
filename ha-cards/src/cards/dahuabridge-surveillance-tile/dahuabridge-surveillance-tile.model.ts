import { z } from "zod";

import {
  browserBridgeUrlSchema,
  vtoCardConfigSchema,
  type SurveillancePanelCardConfig,
} from "../../types/card-config";
import type {LovelaceCardConfig} from "../../types/home-assistant";
import type {BridgeIntercomSnapshot} from "../../ha/bridge-intercom";
import type {NvrEventSummaryModel} from "../../domain/event-summary";

export const configSchema = z.object({
  type: z.literal("custom:dahuabridge-surveillance-tile"),
  device_id: z.string().trim().min(1),
  title: z.string().trim().min(1).optional(),
  browser_bridge_url: browserBridgeUrlSchema.optional(),
  vto: vtoCardConfigSchema,
});

export type CompactCardConfig = z.infer<typeof configSchema> & LovelaceCardConfig;

export const DISCOVERY_CONFIG_BASE: SurveillancePanelCardConfig = {
  type: "custom:dahuabridge-surveillance-panel",
  event_lookback_hours: 12,
  bridge_event_poll_seconds: 15,
  max_events: 14,
};

export const INITIAL_VTO_MICROPHONE_STATE: BridgeIntercomSnapshot = {
  enabled: false,
  phase: "idle",
  statusText: "Mic inactive",
  error: "",
};

export function ensureTileSummaryChannel(
  summary: NvrEventSummaryModel,
  channel: number | null,
): NvrEventSummaryModel {
  if (channel === null || channel <= 0) {
    return summary;
  }
  if (summary.channels.some((item) => item.channel === channel)) {
    return summary;
  }
  if (summary.totalCount <= 0) {
    return summary;
  }
  return {
    ...summary,
    channels: [
      {
        channel,
        totalCount: summary.totalCount,
        items: summary.items,
      },
    ],
  };
}
