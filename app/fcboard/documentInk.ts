import { getFreeDrawSvgPath, newFreeDrawElement } from "@fcboard/element";
import {
  factoryInkDashes,
  factoryInkSamples,
} from "@fcboard/element/factoryInk";
import {
  factoryBrushSamples,
  isFactoryBrush,
} from "@fcboard/element/factoryBrush";
import { factoryNibPath } from "@fcboard/element/factoryNib";
import { pointFrom } from "@fcboard/math";

import type { InkStroke } from "./documents";

const elements = new WeakMap<
  InkStroke,
  ReturnType<typeof newFreeDrawElement>
>();
export const documentInkElement = (stroke: InkStroke) => {
  let element = elements.get(stroke);
  if (!element) {
    element = {
      ...newFreeDrawElement({
        type: "freedraw",
        x: 0,
        y: 0,
        points: stroke.points.map(([x, y]) => pointFrom(x, y)),
        pressures: stroke.pressures || [],
        simulatePressure: stroke.simulatePressure !== false,
        strokeWidth: stroke.width,
        strokeColor: stroke.color,
        backgroundColor: stroke.fill || "transparent",
        opacity: stroke.opacity ?? 100,
        strokeStyle:
          stroke.strokeStyle ||
          (stroke.fcInk?.pen === "dashed" ? "dashed" : "solid"),
        customData: {
          fcInk: stroke.fcInk || { pen: "hard" },
          ...(stroke.drawing ? { fcDrawing: stroke.drawing } : {}),
          ...(stroke.generated ? { fcGenerated: true } : {}),
        },
      }),
      id: stroke.id,
    };
    elements.set(stroke, element);
  }
  return element;
};

const geometry = new WeakMap<InkStroke, ReturnType<typeof createGeometry>>();
const createGeometry = (stroke: InkStroke) => ({
  nib: factoryNibPath(documentInkElement(stroke)),
  path: stroke.fcInk
    ? getFreeDrawSvgPath(documentInkElement(stroke))
    : `M${stroke.points.map((point) => point.join(",")).join(" L")}`,
  filled: isFactoryBrush(documentInkElement(stroke)),
  dashes:
    documentInkElement(stroke).strokeStyle !== "solid"
      ? factoryInkDashes(documentInkElement(stroke))
      : undefined,
  dashOffset: stroke.fcInk?.dashOffset || 0,
});
export const documentStrokeGeometry = (stroke: InkStroke) => {
  let value = geometry.get(stroke);
  if (!value) {
    value = createGeometry(stroke);
    geometry.set(stroke, value);
  }
  return value;
};

export const documentStrokeSamples = (stroke: InkStroke) =>
  !stroke.fcInk
    ? stroke.points
    : (isFactoryBrush(documentInkElement(stroke))
        ? factoryBrushSamples(documentInkElement(stroke))
        : factoryInkSamples(documentInkElement(stroke))
      ).map(({ x, y }): [number, number] => [x, y]);
