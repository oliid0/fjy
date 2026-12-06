import { t } from "@fcboard/fcboard/i18n";
import { fullscreenIcon } from "@fcboard/fcboard/components/icons";

import { OfficeControlIcon } from "./OfficeControlIcon";

import type { ReactNode } from "react";

export const OfficeWindowHeader = ({
  name,
  fullscreen = false,
  toggleFullscreen,
  close,
  drag,
  annotations,
}: {
  name: string;
  fullscreen?: boolean;
  toggleFullscreen?: () => void;
  close: () => void;
  drag?: ReactNode;
  annotations?: ReactNode;
}) => {
  const expand = t(
    fullscreen ? "fcboard.media_exit_fullscreen" : "fcboard.fullscreen",
  );
  const dismiss = t("fcboard.close_document");
  return (
    <header className="fc-office-window-header">
      {!fullscreen && drag && (
        <div className="fc-office-title-drag">{drag}</div>
      )}
      <strong title={name}>{name}</strong>
      <div className="fc-office-window-actions">
        {annotations}
        <button
          type="button"
          title={expand}
          aria-label={expand}
          aria-pressed={fullscreen}
          disabled={!toggleFullscreen}
          onClick={toggleFullscreen}
        >
          {fullscreenIcon}
        </button>
        <button
          type="button"
          title={dismiss}
          aria-label={dismiss}
          onClick={close}
        >
          <OfficeControlIcon name="close" />
        </button>
      </div>
    </header>
  );
};
