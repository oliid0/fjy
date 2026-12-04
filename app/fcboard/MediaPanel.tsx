import { useState, type ReactNode } from "react";
import { t } from "@fcboard/fcboard/i18n";

import { FloatingToolPanel } from "./FloatingToolPanel";
import "./MediaPanel.scss";

export function MediaPanel({
  title,
  width,
  onClose,
  actions,
  children,
}: {
  title: string;
  width: number;
  onClose(): void;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [full, setFull] = useState(false);
  const [scale, setScale] = useState(1);
  return (
    <FloatingToolPanel
      title={title}
      width={width * scale}
      fullscreen={full}
      onClose={onClose}
      className="fc-media-panel"
      headerActions={
        <div className="fc-media-actions">
          {actions}
          <button
            onClick={() => setFull(!full)}
            aria-label={t(
              full ? "fcboard.media_exit_fullscreen" : "fcboard.fullscreen",
            )}
          >
            {full ? "⊡" : "⛶"}
          </button>
        </div>
      }
    >
      <div className="fc-media-content">{children}</div>
      {!full && (
        <input
          type="range"
          aria-label={t("fcboard.recording_panel_size")}
          min="0.7"
          max="1.5"
          step="0.05"
          value={scale}
          onChange={(e) => setScale(Number(e.target.value))}
        />
      )}
    </FloatingToolPanel>
  );
}
