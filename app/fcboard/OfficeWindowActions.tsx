import { t } from "@fcboard/fcboard/i18n";

import { OfficeControlIcon } from "./OfficeControlIcon";

import type { ReactNode } from "react";

export const OfficeWindowActions = ({
  dark,
  fullscreen,
  toggleTheme,
  toggleFullscreen,
  close,
  drag,
}: {
  dark?: boolean;
  fullscreen: boolean;
  toggleTheme?: () => void;
  toggleFullscreen: () => void;
  close: () => void;
  drag?: ReactNode;
}) => {
  const theme = t(dark ? "buttons.lightMode" : "buttons.darkMode");
  const expand = t(
    fullscreen ? "fcboard.media_exit_fullscreen" : "fcboard.fullscreen",
  );
  return (
    <div className="fc-office-window-actions">
      {toggleTheme && (
        <button
          type="button"
          title={theme}
          aria-label={theme}
          onClick={toggleTheme}
        >
          <OfficeControlIcon name={dark ? "bulb" : "moon"} />
        </button>
      )}
      <button
        type="button"
        title={expand}
        aria-label={expand}
        aria-pressed={fullscreen}
        onClick={toggleFullscreen}
      >
        <OfficeControlIcon name="fullscreen" />
      </button>
      <button
        type="button"
        title={t("fcboard.close_document")}
        aria-label={t("fcboard.close_document")}
        onClick={close}
      >
        <OfficeControlIcon name="close" />
      </button>
      {!fullscreen && drag}
    </div>
  );
};
