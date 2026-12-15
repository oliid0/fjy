import { useEffect, useState } from "react";
import Slider from "@mui/material/Slider";
import Switch from "@mui/material/Switch";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import type { FcboardImperativeAPI, UIOptions } from "@fcboard/fcboard/types";

import { useSettingsPage } from "./SettingsNavigation";
import {
  applyCanvasConfiguration,
  canvasConfigurationPatch,
} from "./canvasConfiguration";
import { classroomCommands } from "./commands";
import { TransientMessage } from "./TransientMessage";
import { ThresholdSettings } from "./ThresholdSettings";
import { BackgroundSettings } from "./BackgroundSettings";
import { ToolbarSettings } from "./ToolbarSettings";

export const BoardSettings = ({
  api,
  device,
}: {
  api: FcboardImperativeAPI;
  device?: UIOptions["inkProfile"];
}) => {
  useI18n();
  const page = useSettingsPage();
  const [state, setState] = useState(() => api.getAppState());
  const [document, setDocument] = useState(
    () => !!classroomCommands.read("document"),
  );
  const [error, setError] = useState("");
  useEffect(() => {
    const stops = [
      api.onChange(() => setState(api.getAppState())),
      classroomCommands.watch("document", () =>
        setDocument(!!classroomCommands.read("document")),
      ),
    ];
    return () => stops.forEach((stop) => stop());
  }, [api]);
  const update = (input: Record<string, unknown>) => {
    try {
      applyCanvasConfiguration(
        api,
        canvasConfigurationPatch(api, input, device),
      );
      setError("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  return (
    <>
      {page === "toolbar" && <ToolbarSettings />}
      {page === "background" &&
        (document ? (
          <p>
            {t(
              "fcboard.this_action_is_for_the_board_in_a_document_turn_pages_annotate_circle_undo_or_describe_what_to",
            )}
          </p>
        ) : (
          <BackgroundSettings state={state} onChange={update} />
        ))}
      {page === "general" && (
        <>
          <label>
            {t("fcboard.multi_point_switch")}
            <Switch
              checked={state.multiStroke !== false}
              disabled={document}
              onChange={(_, value) => update({ multiStroke: value })}
            />
          </label>

          <label>
            {t("fcboard.factorySettings.dual_pen")}
            <Switch
              checked={state.whiteboardDualPen ?? device?.dualPen ?? false}
              onChange={(_, checked) => update({ dualPen: checked })}
            />
          </label>
          <label>
            {t("fcboard.pen_pressure")}
            <Switch
              checked={state.whiteboardPressure === true}
              onChange={(_, checked) => update({ pressure: checked })}
            />
          </label>
          <label>
            {t("fcboard.toolbar_collapse_control")}
            <Switch
              checked={!!state.toolbarCollapseEnabled}
              onChange={(_, checked) => update({ toolbarCollapse: checked })}
            />
          </label>
          <label>
            {t("fcboard.toolbar_text")}
            <Switch
              checked={state.whiteboardToolbarText !== false}
              onChange={(_, checked) => update({ toolbarText: checked })}
            />
          </label>
          <label>
            {t("fcboard.factorySettings.nib")}
            <Switch
              checked={
                device?.hardNibAvailable !== false &&
                (state.whiteboardHardNib ?? device?.hardNib ?? true)
              }
              disabled={device?.hardNibAvailable === false}
              onChange={(_, checked) => update({ hardNib: checked })}
            />
          </label>
          <label className="fc-settings-brush-variation">
            {t("fcboard.factorySettings.variation")}
            <Slider
              aria-label={t("fcboard.factorySettings.variation")}
              min={0}
              max={50}
              valueLabelDisplay="auto"
              value={state.whiteboardBrushVariation ?? 35}
              onChange={(_, value) => update({ brushVariation: value })}
            />
            <output>{state.whiteboardBrushVariation ?? 35}</output>
          </label>
          <label>
            {t("fcboard.palm_erasing")}
            <Switch
              checked={state.palmEraser !== false}
              onChange={(_, checked) => update({ palmEraser: checked })}
            />
          </label>
        </>
      )}
      {page === "touch" && (
        <ThresholdSettings
          state={state}
          device={device}
          onChange={update}
          onReset={() => {
            const scale = window.devicePixelRatio || 1;
            const defaults = device?.factoryThresholds;
            applyCanvasConfiguration(api, {
              palmEraserThreshold: defaults?.palm
                ? ((defaults.palm / scale) * 2) / 3
                : undefined,
              whiteboardFineThreshold: defaults?.fine
                ? ((defaults.fine / scale) * 4) / 5
                : undefined,
              whiteboardThickThreshold: defaults?.thick
                ? ((defaults.thick / scale) * 4) / 5
                : undefined,
            });
          }}
        />
      )}
      {error && (
        <TransientMessage role="alert" className="fc-error" message={error} />
      )}
    </>
  );
};
