import {
  createInlineVegaView,
  vega,
} from "@fcboard/fcboard/visualizationRuntime";

import type { DataURL } from "@fcboard/fcboard/types";

import {
  curveSpec,
  functionColors,
  plotSize,
  type FunctionStroke,
} from "./curveSpec";

import { functionView } from "./plotModel";

import type { Plot, Geometry } from "./plotModel";

export { plotSize, functionColors, graphNumber } from "./curveSpec";
export type { FunctionStroke } from "./curveSpec";
const canvasViews = new WeakMap<
  CanvasRenderingContext2D,
  {
    style: string;
    view: ReturnType<typeof createInlineVegaView>;
  }
>();
/** One Canvas implementation paints both the TSX floating view and its saved
 * PNG. The transparent backing shows the actual board/document background. */
export const drawCurve = (
  data: Geometry,
  context: CanvasRenderingContext2D,
  plot: Plot,
  color = functionColors[0] as string,
  size = plotSize,
  stroke: FunctionStroke = {},
) => {
  const spec = curveSpec(data, plot, color, size, stroke);
  const style = JSON.stringify([
    size.width,
    size.height,
    stroke,
    plot.vegaMarks,
  ]);
  let entry = canvasViews.get(context);
  if (!entry || entry.style !== style) {
    entry?.view.finalize();
    entry = { style, view: createInlineVegaView(spec) };
    canvasViews.set(context, entry);
  } else {
    for (const source of spec.data || []) {
      if ("values" in source && Array.isArray(source.values)) {
        entry.view.data(source.name, source.values);
      }
    }
    for (const signal of spec.signals || []) {
      if ("value" in signal) {
        entry.view.signal(signal.name, signal.value);
      }
    }
  }
  const { view } = entry;
  context.save();
  try {
    context.clearRect(0, 0, size.width, size.height);
    // All datasets are inline. The synchronous dataflow is ready before PNG export.
    view.run();
    new vega.CanvasRenderer()
      .initialize(null, size.width, size.height, [40, 20], 1, {
        externalContext: context,
      })
      .render((view.scenegraph() as unknown as { root: unknown }).root);
  } finally {
    context.restore();
  }
  return data;
};

// Keep one render target for successive exports. Recreating it on every
// stroke also discarded the Vega dataflow cached by drawCurve.
let exportContext: CanvasRenderingContext2D | undefined;
let releaseExport: ReturnType<typeof setTimeout> | undefined;
const releaseGraphExport = () => {
  if (exportContext) {
    canvasViews.get(exportContext)?.view.finalize();
    canvasViews.delete(exportContext);
    exportContext.canvas.width = 0;
    exportContext = undefined;
  }
  releaseExport = undefined;
};

export const curveImage = (
  data: Geometry,
  plot: Plot,
  color = functionColors[0] as string,
  stroke: FunctionStroke = {},
): DataURL => {
  if (!exportContext) {
    const canvas = document.createElement("canvas");
    canvas.width = plotSize.width * 2;
    canvas.height = plotSize.height * 2;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("The function graph could not be rendered");
    }
    context.scale(2, 2);
    exportContext = context;
  }
  clearTimeout(releaseExport);
  releaseExport = setTimeout(releaseGraphExport, 10000);
  drawCurve(data, exportContext, plot, color, plotSize, stroke);
  return exportContext.canvas.toDataURL("image/png") as DataURL;
};

// The canvas graph uses this padding. Normalised coordinates keep pointer math
// correct after the saved image is resized or rotated.
export const functionGraphLocation = (u: number, v: number) => ({
  x: (u * plotSize.width - 40) / (plotSize.width - 60),
  y: 1 - (v * plotSize.height - 20) / (plotSize.height - 40),
});

export const zoomFunctionGraph = (
  plot: Plot,
  factor: number,
  from: { x: number; y: number },
  to = from,
): Plot => {
  const view = functionView(plot);
  factor = Math.max(0.05, Math.min(20, factor));
  const width = Math.min(
    2000,
    Math.max(0.0002, (view.right - view.left) / factor),
  );
  const height = Math.min(
    2000,
    Math.max(0.0002, (view.top - view.bottom) / factor),
  );
  const left = view.left + from.x * (view.right - view.left) - to.x * width;
  const bottom =
    view.bottom + from.y * (view.top - view.bottom) - to.y * height;
  if (
    ![left, bottom, left + width, bottom + height].every(
      (value) => Number.isFinite(value) && Math.abs(value) <= 1e6,
    )
  ) {
    return plot;
  }
  return {
    ...plot,
    range: Math.max(width, height) / 2,
    view: { left, right: left + width, bottom, top: bottom + height },
  };
};
