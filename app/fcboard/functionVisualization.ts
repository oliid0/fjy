import { curveImage, drawCurve } from "./curveCanvas";
import { functionGeometry } from "./functionGeometry";

import type { FunctionStroke, plotSize } from "./curveCanvas";
import type { Plot } from "./plotModel";

export {
  plotSize,
  functionColors,
  graphNumber,
  functionGraphLocation,
  zoomFunctionGraph,
} from "./curveCanvas";
export type { FunctionStroke } from "./curveCanvas";

export const drawFunctionGraph = (
  context: CanvasRenderingContext2D,
  plot: Plot,
  color?: string,
  size?: typeof plotSize,
  stroke?: FunctionStroke,
) => drawCurve(functionGeometry(plot), context, plot, color, size, stroke);

export const functionGraphImage = (
  plot: Plot,
  color?: string,
  stroke?: FunctionStroke,
) => curveImage(functionGeometry(plot), plot, color, stroke);
