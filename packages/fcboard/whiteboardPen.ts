import { DEFAULT_ELEMENT_PROPS } from "@fcboard/common";

import type { FactoryInkData } from "@fcboard/element/factoryInk";

import type { AppState } from "./types";
import type { UIOptions } from "./types";

export type PenPreferences = Pick<
  AppState,
  | "currentItemStrokeWidth"
  | "currentItemPenMode"
  | "whiteboardPenWidths"
  | "currentItemStrokeColor"
  | "currentItemInkGradient"
  | "currentItemInkAssist"
  | "whiteboardPenTip"
  | "whiteboardPenTips"
  | "whiteboardDualPen"
  | "whiteboardThickThreshold"
>;

const defaultThickColor = "#ff0000";

export const thickContactThreshold = (
  state: Pick<PenPreferences, "whiteboardThickThreshold" | "whiteboardDualPen">,
  device?: { thickThreshold?: number; dualPen?: boolean },
) =>
  state.whiteboardThickThreshold ??
  device?.thickThreshold ??
  (state.whiteboardDualPen ?? device?.dualPen
    ? 20 / Math.max(1, globalThis.devicePixelRatio || 1)
    : undefined);

/** HPenSettingWindow selects a profile to edit; HTool chooses one per contact. */
export const switchWhiteboardTip = (
  state: PenPreferences,
  tip: "fine" | "thick",
) => {
  const previous =
    state.whiteboardPenTip || (state.whiteboardDualPen ? "fine" : "thick");
  const activeWidth =
    state.whiteboardDualPen &&
    !state.whiteboardPenTip &&
    state.currentItemStrokeWidth === DEFAULT_ELEMENT_PROPS.strokeWidth
      ? DEFAULT_ELEMENT_PROPS.strokeWidth / 2
      : state.currentItemStrokeWidth;
  if (tip === previous) {
    return {
      ...(state.whiteboardDualPen
        ? {
            whiteboardPenTip: tip,
            currentItemPenMode:
              state.currentItemPenMode === "brush"
                ? ("brush" as const)
                : ("hard" as const),
            currentItemInkAssist: undefined,
          }
        : {}),
      currentItemStrokeColor: state.currentItemStrokeColor,
      currentItemStrokeWidth: activeWidth,
      currentItemInkGradient: state.currentItemInkGradient,
      whiteboardPenTipsVersion: 2 as const,
    };
  }
  const profiles = {
    ...state.whiteboardPenTips,
    [previous]: {
      mode: state.currentItemPenMode || "hard",
      color: state.currentItemStrokeColor,
      gradient: state.currentItemInkGradient,
      width: activeWidth,
      widths: state.whiteboardPenWidths,
      assist: state.currentItemInkAssist,
    },
  };
  // User-confirmed defaults: fine2, thick4; retain each edited profile.
  const next = profiles[tip] || {
    mode: "hard" as const,
    color:
      state.whiteboardDualPen && tip === "thick"
        ? defaultThickColor
        : state.currentItemStrokeColor,
    gradient:
      state.whiteboardDualPen && tip === "thick"
        ? undefined
        : state.currentItemInkGradient,
    width: DEFAULT_ELEMENT_PROPS.strokeWidth * (tip === "fine" ? 0.5 : 1),
    widths: undefined,
    assist: undefined,
  };
  return {
    whiteboardPenTip: tip,
    whiteboardPenTipsVersion: 2 as const,
    whiteboardPenTips: profiles,
    currentItemPenMode:
      state.whiteboardDualPen && next.mode !== "brush" ? "hard" : next.mode,
    currentItemStrokeColor: next.color,
    currentItemInkGradient: next.gradient,
    currentItemStrokeWidth: next.width,
    whiteboardPenWidths: next.widths,
    currentItemInkAssist: state.whiteboardDualPen ? undefined : next.assist,
  };
};

export const contactPenPreferences = <T extends PenPreferences>(
  state: T,
  contact: { width: number; height: number },
  device?: { thickThreshold?: number; dualPen?: boolean },
): T => {
  const threshold = thickContactThreshold(state, device);
  if (
    !(state.whiteboardDualPen ?? device?.dualPen) ||
    !threshold ||
    !Number.isFinite(threshold) ||
    threshold <= 0
  ) {
    return state;
  }
  const width = Number.isFinite(contact.width) ? Math.max(0, contact.width) : 0;
  const height = Number.isFinite(contact.height)
    ? Math.max(0, contact.height)
    : 0;
  const size = Math.min(width, height);
  const tip = size >= threshold ? "thick" : "fine";
  return {
    ...state,
    ...switchWhiteboardTip({ ...state, whiteboardDualPen: true }, tip),
    whiteboardPenTip: tip,
  };
};

export const fixedRecognitionWidth = (
  assist: AppState["currentItemInkAssist"],
) => assist === "shape" || assist === "function" || assist === "calculation";

/** One calibrated style for the main canvas and courseware's normalized coordinates. */
export const whiteboardInkStyle = (
  state: PenPreferences &
    Pick<
      AppState,
      | "currentItemOpacity"
      | "whiteboardBrushVariation"
      | "whiteboardHardNib"
      | "whiteboardPressure"
    >,
  contact: {
    width: number;
    height: number;
    pointerType: string;
    pressure?: number;
    pressureSamples?: boolean;
    isPrimary?: boolean;
  },
  device: UIOptions["inkProfile"] | undefined,
  sceneUnitsPerCssPixel: number,
) => {
  const pen = contactPenPreferences(state, contact, device);
  const fixedWidth = fixedRecognitionWidth(state.currentItemInkAssist);
  const mode = fixedWidth ? "hard" : pen.currentItemPenMode || "hard";
  const pressure =
    !fixedWidth &&
    state.whiteboardPressure === true &&
    (contact.pressureSamples ??
      ((contact.pointerType === "pen" || contact.pointerType === "touch") &&
        contact.pressure !== undefined &&
        contact.pressure > 0 &&
        contact.pressure < 1 &&
        (contact.pressure !== 0.5 ||
          contact.pointerType === "pen" ||
          device?.touchPressure === true)));
  const nib =
    mode === "hard" &&
    !fixedWidth &&
    device?.hardNibAvailable !== false &&
    (state.whiteboardHardNib ?? device?.hardNib ?? false);
  const fcInk: FactoryInkData = {
    version: mode === "brush" || (mode === "hard" && (nib || pressure)) ? 3 : 2,
    pen: mode,
    subpixel: true,
    // Contact size selects the nib and its styling. The user-selected
    // recognition pen must still recognize contacts measured as the other tip.
    assist: state.currentItemInkAssist,
    tip: pen.whiteboardPenTip || "thick",
    variation: state.whiteboardBrushVariation ?? 45,
    ...(mode === "hard" ? { nib, pressure } : {}),
    ...(pen.currentItemInkGradient
      ? {
          gradient: {
            palette: pen.currentItemInkGradient,
            size:
              (320 / Math.max(1, globalThis.devicePixelRatio || 1)) *
              sceneUnitsPerCssPixel,
          },
        }
      : {}),
    unit: ((device?.hardPenWidth ?? 4) / 4) * sceneUnitsPerCssPixel,
  };
  return {
    strokeColor: pen.currentItemStrokeColor,
    strokeWidth:
      (pen.currentItemStrokeWidth / DEFAULT_ELEMENT_PROPS.strokeWidth) *
      (mode === "brush"
        ? device?.brushPenWidth ?? 15
        : device?.hardPenWidth ?? 4) *
      sceneUnitsPerCssPixel,
    opacity:
      mode === "highlighter"
        ? Math.round((state.currentItemOpacity * 110) / 255)
        : state.currentItemOpacity,
    simulatePressure: !pressure,
    strokeStyle: mode === "dashed" ? ("dashed" as const) : ("solid" as const),
    customData: { fcInk },
  };
};

/** HDataSet keeps PenWidth and BZPenWidth separately; colour stays shared. */
export const switchWhiteboardPen = (
  state: Pick<
    AppState,
    "currentItemStrokeWidth" | "currentItemPenMode" | "whiteboardPenWidths"
  >,
  mode: NonNullable<AppState["currentItemPenMode"]>,
): Pick<
  AppState,
  "currentItemStrokeWidth" | "currentItemPenMode" | "whiteboardPenWidths"
> => {
  const previous = state.currentItemPenMode === "brush" ? "brush" : "hard";
  const next = mode === "brush" ? "brush" : "hard";
  const widths = {
    ...state.whiteboardPenWidths,
    [previous]: state.currentItemStrokeWidth,
  };
  return {
    whiteboardPenWidths: widths,
    currentItemPenMode: mode,
    currentItemStrokeWidth: widths[next] || DEFAULT_ELEMENT_PROPS.strokeWidth,
  };
};

/** Oriented four-line frame in the same coordinate space as the contact. */
export const fourLineFence = (box: {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
}) =>
  [
    box.x + box.width / 2,
    box.y + box.height / 2,
    box.width / 2,
    box.height / 2,
    Math.cos(box.angle),
    Math.sin(box.angle),
  ] as const;

export const insideFourLineFence = (
  [cx, cy, halfWidth, halfHeight, cos, sin]: ReturnType<typeof fourLineFence>,
  x: number,
  y: number,
) => {
  const dx = x - cx;
  const dy = y - cy;
  return (
    Math.abs(dx * cos + dy * sin) <= halfWidth + 0.0001 &&
    Math.abs(dy * cos - dx * sin) <= halfHeight + 0.0001
  );
};
