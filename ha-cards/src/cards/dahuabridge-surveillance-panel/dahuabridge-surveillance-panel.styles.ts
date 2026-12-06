import { css } from "lit";

import { surveillancePanelBaseStyles, surveillancePanelOverviewStyles } from "../../styles/surveillance-panel-styles";

export const surveillancePanelDetailStyles = css`
  .detail-shell {
    display: grid;
    grid-template-rows: auto auto auto;
    height: auto;
    min-height: 0;
  }

  .detail-header {
    padding: 15px 15px 0;
    display: grid;
    gap: 8px;
  }

  .detail-title {
    font-size: 20px;
    font-weight: 600;
    line-height: 1.2;
    overflow-wrap: anywhere;
  }

  .detail-tabs {
    display: flex;
    gap: 8px;
    padding: 0 2px 10px;
    flex-wrap: wrap;
  }

  .detail-main {
    min-height: 0;
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    gap: 12px;
    padding: 0;
    overflow: hidden;
  }

  .video-panel {
    padding: 16px;
    border-bottom: 1px solid var(--db-border);
    display: grid;
    gap: 14px;
  }

  .detail-media-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
  }

  .detail-media-group {
    align-items: center;
  }

  .detail-media-group-spacer {
    flex: 1 1 auto;
  }

  .detail-media-event-counts {
    display: flex;
    justify-content: flex-end;
    min-width: 0;
  }

  .detail-media-event-counts .tile-event-counts-inline {
    justify-content: flex-end;
  }

  .detail-media-separator {
    width: 1px;
    align-self: stretch;
    min-height: 28px;
    background: rgba(106, 199, 255, 0.18);
  }

  .viewport {
    position: relative;
    border-radius: 8px;
    overflow: hidden;
    aspect-ratio: 16 / 9;
    min-height: min(54vh, 560px);
    border: 1px solid var(--db-border);
  }

  .viewport-controls {
    position: absolute;
    left: 14px;
    right: 14px;
    bottom: 14px;
    z-index: 3;
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    align-items: flex-end;
    gap: 10px;
    padding-left: min(320px, 42%);
    pointer-events: none;
  }

  .viewport-controls .control-button,
  .viewport-controls .icon-button,
  .viewport-controls .stream-volume-control {
    pointer-events: auto;
  }

  .viewport-controls .icon-button {
    width: 36px;
    height: 36px;
    border-radius: 999px;
    border-color: rgba(255, 255, 255, 0.14);
    background: rgba(7, 18, 29, 0.58);
    backdrop-filter: blur(14px);
    -webkit-backdrop-filter: blur(14px);
    flex: 0 0 auto;
  }

  .stream-volume-control {
    position: relative;
    display: inline-flex;
    align-items: center;
  }

  .volume-popover {
    position: absolute;
    right: 0;
    bottom: calc(100% + 8px);
    width: 138px;
    padding: 9px 10px;
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.18);
    background: rgba(7, 18, 29, 0.9);
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
    backdrop-filter: blur(16px);
    -webkit-backdrop-filter: blur(16px);
    opacity: 0;
    transform: translateY(6px);
    visibility: hidden;
    transition: opacity 0.16s ease, transform 0.16s ease, visibility 0.16s ease;
  }

  .stream-volume-control:hover .volume-popover,
  .stream-volume-control:focus-within .volume-popover {
    opacity: 1;
    transform: translateY(0);
    visibility: visible;
  }

  .volume-slider {
    display: block;
  }

  .viewport.empty {
    display: grid;
    place-items: center;
    color: var(--db-text-soft);
  }

  .slider-wrap {
    display: grid;
    gap: 8px;
  }

  input[type="range"] {
    width: 100%;
    accent-color: var(--db-cyan);
    margin: 0;
  }

  .archive-seek-range-wrap {
    position: relative;
    display: grid;
    align-items: center;
    min-height: 24px;
  }

  .archive-seek-range {
    position: relative;
    z-index: 1;
  }

  .archive-seek-grid {
    position: absolute;
    top: 50%;
    left: 0;
    right: 0;
    height: 18px;
    transform: translateY(-50%);
    pointer-events: none;
    border-left: 1px solid rgba(148, 163, 184, 0.34);
    border-right: 1px solid rgba(148, 163, 184, 0.34);
    background-image:
      linear-gradient(to right, rgba(106, 199, 255, 0.28) 1px, transparent 1px),
      linear-gradient(to right, rgba(148, 163, 184, 0.2) 1px, transparent 1px);
    background-size:
      var(--archive-seek-grid-hour, 4.1667%) 100%,
      var(--archive-seek-grid-half-hour, 2.0833%) 100%;
    background-repeat: repeat-x;
  }

  .archive-seek-range-wrap datalist {
    display: none;
  }

  .archive-seek-grid-labels {
    position: relative;
    height: 14px;
    margin-top: -4px;
    color: var(--db-text-soft);
    font-size: 10px;
    font-weight: 600;
    line-height: 1;
    pointer-events: none;
  }

  .archive-seek-grid-label {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
    white-space: nowrap;
  }

  .ptz-overlay {
    position: absolute;
    inset: 14px;
    pointer-events: none;
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 14px;
    align-items: end;
    z-index: 2;
  }

  .ptz-card {
    pointer-events: auto;
    width: min(290px, 100%);
    border-radius: 8px;
    border: 1px solid rgba(52, 216, 255, 0.3);
    background: rgba(5, 16, 27, 0.88);
    padding: 14px;
    display: grid;
    gap: 12px;
    box-shadow: var(--db-shadow);
  }

  .ptz-grid {
    display: grid;
    grid-template-columns: repeat(3, 48px);
    gap: 8px;
    justify-content: center;
  }

  .ptz-grid .icon-button {
    width: 48px;
    height: 48px;
    border-radius: 50%;
  }

  .events {
    padding: 14px;
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    gap: 12px;
    min-height: 0;
    border: 1px solid rgba(106, 199, 255, 0.14);
    border-radius: 8px;
    background: rgba(7, 18, 29, 0.64);
    overflow: hidden;
  }

  .events-toolbar,
  .event-toolbar-row,
  .event-range-meta,
  .event-detail-list,
  .event-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
  }

  .events-toolbar,
  .event-toolbar-row {
    justify-content: space-between;
  }

  .event-filter-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 10px;
  }

  .event-filter {
    display: grid;
    gap: 6px;
    min-width: 0;
  }

  .event-filter-label {
    font-size: 11px;
    text-transform: uppercase;
    color: var(--db-text-soft);
    letter-spacing: 0;
  }

  .event-filter-select {
    width: 100%;
    min-width: 0;
    height: 38px;
    border-radius: 8px;
    border: 1px solid var(--db-border);
    background: rgba(7, 18, 29, 0.9);
    color: var(--db-text);
    padding: 0 12px;
    outline: none;
  }

  .events-list {
    min-height: 0;
    max-height: min(630px, 65vh);
    overflow: auto;
    display: grid;
    gap: 10px;
    padding-right: 2px;
  }

  .history-range {
    width: min(280px, 100%);
    display: grid;
    gap: 6px;
  }

  .history-range input[type="range"] {
    width: 100%;
  }

  .timeline-scroll {
    display: grid;
    gap: 10px;
    min-height: 0;
  }

  .event-card {
    border: 1px solid var(--db-border);
    border-radius: 8px;
    padding: 12px;
    background: rgba(6, 16, 26, 0.72);
    display: grid;
    gap: 8px;
  }

  .event-card-body {
    display: grid;
    gap: 8px;
  }

  .event-card.warning {
    border-color: rgba(248, 161, 29, 0.32);
  }

  .event-card.info {
    border-color: rgba(75, 129, 255, 0.32);
  }

  .event-card.success {
    border-color: rgba(65, 217, 140, 0.32);
  }

  .event-card.critical {
    border-color: rgba(255, 95, 121, 0.32);
  }

  .event-card .split-row .badge {
    padding: 2px 10px;
    border-radius: 8px;
  }
`;

export const surveillancePanelResponsiveStyles = css`
  @media (max-width: 1360px) {
    .shell {
      grid-template-columns: minmax(240px, 280px) minmax(0, 1fr);
      grid-template-areas:
        "header header"
        "sidebar main"
        "inspector inspector"
        "events events";
    }
  }

  @media (max-width: 980px) {
    ha-card {
      aspect-ratio: auto;
      height: auto;
      min-height: auto;
    }

    .shell {
      grid-template-columns: minmax(0, 1fr);
      grid-template-areas:
        "header"
        "sidebar"
        "main"
        "inspector";
      height: auto;
    }

    .header {
      grid-template-columns: minmax(0, 1fr);
    }

    .header-chip-row {
      flex: initial;
    }

    .sidebar.mobile-hidden,
    .inspector.mobile-hidden {
      display: none;
    }

    .viewport {
      min-height: 300px;
    }

    .viewport-controls {
      left: 10px;
      right: 10px;
      bottom: 10px;
      justify-content: stretch;
      padding-left: 0;
    }

    .viewport-controls .control-button[data-compact="true"] {
      flex: 1 1 128px;
      justify-content: center;
    }

    .volume-popover {
      right: auto;
      left: 0;
    }
  }

  @media (max-width: 720px) {
    .shell {
      display:block;
      padding: 12px;
      gap: 12px;
    }

    .key-value-grid {
      grid-template-columns: 1fr;
    }

    .header-chip-row {
      width: 100%;
    }

    .header-chip {
      width: 100%;
    }

    .overview-grid {
      grid-template-columns: 1fr;
    }

    .ptz-capability-grid {
      grid-template-columns: 1fr;
    }

    .aux-capability-grid {
      grid-template-columns: 1fr;
    }

    .stream-profile-grid {
      grid-template-columns: 1fr;
    }

    .nvr-summary-grid {
      grid-template-columns: 1fr;
    }

    .nvr-summary-chip-grid {
      grid-template-columns: 1fr;
    }

    .event-filter-grid {
      grid-template-columns: 1fr;
    }

    .nvr-channel-row {
      align-items: flex-start;
    }
  }
`;

export const surveillancePanelStyles = [
  surveillancePanelBaseStyles,
  surveillancePanelOverviewStyles,
  surveillancePanelDetailStyles,
  surveillancePanelResponsiveStyles,
];
