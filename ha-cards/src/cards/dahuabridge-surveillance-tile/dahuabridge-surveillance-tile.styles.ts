import { css } from "lit";

import { surveillancePanelBaseStyles, surveillancePanelOverviewStyles } from "../../styles/surveillance-panel-styles";

export const surveillanceTileStyles = [
    surveillancePanelBaseStyles,
    surveillancePanelOverviewStyles,
    css`
      :host {
        height: auto;
      }

      ha-card {
        aspect-ratio: auto;
        min-height: 0;
        max-height: none;
        height: auto;
        background: rgba(6, 16, 26, 0.98);
      }

      .tile-shell {
        display: grid;
        gap: 0;
        padding: 0;
      }

      .tile-card {
        position: relative;
        overflow: hidden;
        border-radius: 8px;
        border: 1px solid var(--db-border);
        background: rgba(5, 13, 21, 0.92);
      }

      .tile-card .tile-media {
        aspect-ratio: 16 / 9;
        border-bottom: 0;
      }

      .tile-topbar {
        position: absolute;
        top: 10px;
        left: 10px;
        z-index: 2;
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 10px;
        pointer-events: none;
      }

      .tile-topbar-copy {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        min-width: 0;
        max-width: 100%;
      }

      .tile-title-banner {
        min-width: 0;
        max-width: 100%;
        flex: 1 1 auto;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(7, 18, 29, 0.56);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
      }

      .tile-title-banner .tile-name {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .tile-indicators {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 999px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: rgba(7, 18, 29, 0.56);
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
      }

      .tile-indicators .recording-dot {
        width: 8px;
        height: 8px;
      }

      .tile-controls {
        right: 10px;
        bottom: 10px;
        gap: 6px;
      }

      .tile-overlay-badges {
        padding-right: 212px;
      }

      .tile-copy {
        display: grid;
        gap: 8px;
      }

      .tile-copy .badge {
        max-width: 100%;
      }

      @media (max-width: 480px) {
        .tile-topbar-copy {
          flex-wrap: wrap;
        }

        .tile-overlay-badges {
          padding-right: 0;
          padding-bottom: 54px;
        }

        .tile-controls {
          left: 10px;
          right: 10px;
          justify-content: flex-end;
          flex-wrap: wrap;
        }
      }
    `,
];
