import { factoryNibControls } from "./factoryNib";

import type { FcboardFreeDrawElement } from "./types";
import type { NativeInkPalette } from "./nativeInkColor";

export type FactoryInkData = {
  version: 2 | 3;
  pen: "hard" | "brush" | "highlighter" | "dashed" | "rainbow";
  unit: number;
  variation?: number;
  tip?: "fine" | "thick";
  finished?: boolean;
  nib?: boolean;
  pressure?: boolean;
  /** Original surviving nib, relative to the first point, in stroke-width units. */
  nibPath?: [number, number][];
  assist?: "text" | "shape" | "magic" | "function" | "calculation" | "language";
  centerline?: boolean;
  /** New ink retains contact precision; older saved strokes keep their geometry. */
  subpixel?: boolean;
  brushWidths?: number[];
  brushAngle?: number;
  dashOffset?: number;
  rainbow?: { x: number; width: number };
  gradient?: { palette: NativeInkPalette; size: number };
};

/** Pointer-up is distinct from a live sample; HBezierObject.onUp tapers to zero. */
export const finishFactoryInk = (ink: FactoryInkData | undefined) =>
  ink ? { ...ink, finished: true } : undefined;

export const isFactoryStroke = (element: FcboardFreeDrawElement) =>
  element.customData?.fcInk?.version === 2 &&
  element.customData.fcInk.pen !== "brush";

export const factoryInkUnit = (element: FcboardFreeDrawElement) => {
  const value = element.customData?.fcInk?.unit;
  return Number.isFinite(value) && value > 0 ? value : 1;
};

const roundInk = (coordinate: number, unit: number) => {
  const pixels = Math.fround(coordinate / unit);
  const integer = Math.trunc(pixels);
  const fraction = pixels - integer;
  return (integer + (fraction <= 0.3 ? 0 : fraction < 0.7 ? 0.5 : 1)) * unit;
};

// A midpoint quadratic cuts back from a sharp reversal. Keep the real
// vertex on turns of at least 90 degrees, ignoring sub-nib jitter. Match
// NativeInkRaster.sharpTurn (each leg there spans half a sample interval).
export const sharpInkTurn = (
  element: FcboardFreeDrawElement,
  i: number,
  unit: number,
) => {
  if (i < 2 || !element.customData?.fcInk?.subpixel) {
    return false;
  }
  const points = element.points;
  const ax = points[i - 1][0] - points[i - 2][0];
  const ay = points[i - 1][1] - points[i - 2][1];
  const bx = points[i][0] - points[i - 1][0];
  const by = points[i][1] - points[i - 1][1];
  const minimum = 16 * unit * unit;
  return (
    ax * bx + ay * by <= 0 &&
    ax * ax + ay * ay >= minimum &&
    bx * bx + by * by >= minimum
  );
};

/** HObject.round and HCurveObject.continueStroke: half-pixel quadratic midpoints. */
export const traceFactoryInk = (
  element: FcboardFreeDrawElement,
  target: Pick<Path2D, "moveTo" | "lineTo" | "quadraticCurveTo">,
  from = 0,
  complete = true,
) => {
  const points = element.points;
  if (!points.length) {
    return;
  }
  if (element.customData?.fcInk?.centerline === true) {
    if (!from) {
      target.moveTo(points[0][0], points[0][1]);
    }
    for (let i = Math.max(1, from); i < points.length; i++) {
      target.lineTo(points[i][0], points[i][1]);
    }
    const last = points.at(-1)!;
    if (complete) {
      target.lineTo(last[0], last[1]);
    }
    return;
  }
  const unit = factoryInkUnit(element);
  const nib = factoryNibControls(element);
  const round = (coordinate: number) =>
    element.customData?.fcInk?.subpixel
      ? coordinate
      : roundInk(coordinate, unit);
  if (!from) {
    target.moveTo(round(points[0][0]), round(points[0][1]));
  }
  for (let i = Math.max(1, from); i < points.length - (nib ? 1 : 0); i++) {
    const a = points[i - 1];
    const b = points[i];
    if (sharpInkTurn(element, i, unit)) {
      target.lineTo(a[0], a[1]);
      target.lineTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      continue;
    }
    target.quadraticCurveTo(
      round(a[0]),
      round(a[1]),
      round((a[0] + b[0]) / 2),
      round((a[1] + b[1]) / 2),
    );
  }
  const last = points.at(-1)!;
  // Keep the visible tip at the latest real sample; do not predict future ink.
  if (complete && !nib) {
    target.lineTo(round(last[0]), round(last[1]));
  }
};

export const factoryInkPath = (element: FcboardFreeDrawElement) => {
  const path: string[] = [];
  traceFactoryInk(element, {
    moveTo: (x, y) => path.push(`M${x},${y}`),
    lineTo: (x, y) => path.push(`L${x},${y}`),
    quadraticCurveTo: (a, b, x, y) => path.push(`Q${a},${b} ${x},${y}`),
  });
  return path.join(" ");
};

/** Sample the rendered quadratics for geometric erasure, never their control polygon. */
export const factoryInkSamples = (element: FcboardFreeDrawElement) => {
  const unit = factoryInkUnit(element);
  const sampled = element.customData?.fcInk?.centerline === true;
  const subpixel = element.customData?.fcInk?.subpixel === true;
  const node = (
    x: number,
    y: number,
    pressure: number,
    sourceIndex: number,
  ) => ({
    x: sampled || subpixel ? x : roundInk(x, unit),
    y: sampled || subpixel ? y : roundInk(y, unit),
    pressure,
    sourceIndex,
  });
  const nodes = element.points.map(([x, y], i) =>
    node(x, y, element.pressures[i] ?? 0.5, i),
  );
  if (sampled || nodes.length < 2) {
    return nodes;
  }
  const samples = [nodes[0]];
  const nib = factoryNibControls(element);
  let source = nodes[0];
  for (let i = 1; i < nodes.length - (nib ? 1 : 0); i++) {
    const previous = element.points[i - 1];
    const current = element.points[i];
    const control = nodes[i - 1];
    const end = node(
      (previous[0] + current[0]) / 2,
      (previous[1] + current[1]) / 2,
      (control.pressure + nodes[i].pressure) / 2,
      i,
    );
    if (sharpInkTurn(element, i, unit)) {
      samples.push(control, end);
      source = end;
      continue;
    }
    // Quadratic-to-chord error <= |P0 - 2P1 + P2| / (4 * steps²).
    // Keep it below 1/64 of a calibrated physical pixel, with bounded import work.
    const steps = Math.max(
      1,
      Math.min(
        4096,
        Math.ceil(
          Math.sqrt(
            Math.hypot(
              source.x - 2 * control.x + end.x,
              source.y - 2 * control.y + end.y,
            ) /
              ((4 * unit) / 64),
          ),
        ),
      ),
    );
    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const a = 1 - t;
      samples.push({
        x: a * a * source.x + 2 * a * t * control.x + t * t * end.x,
        y: a * a * source.y + 2 * a * t * control.y + t * t * end.y,
        pressure:
          a * a * source.pressure +
          2 * a * t * control.pressure +
          t * t * end.pressure,
        sourceIndex: i,
      });
    }
    source = end;
  }
  if (!nib) {
    samples.push(nodes.at(-1)!);
  }
  return samples;
};

export const factoryInkDashes = (element: FcboardFreeDrawElement) => {
  const unit = factoryInkUnit(element);
  if (element.strokeStyle === "dotted") {
    return [0, Math.max(2 * element.strokeWidth, 6 * unit)];
  }
  return [
    Math.max(1.6 * element.strokeWidth, 8 * unit),
    Math.max(1.8 * element.strokeWidth, 10 * unit),
  ];
};
