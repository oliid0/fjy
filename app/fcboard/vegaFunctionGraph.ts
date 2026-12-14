import { curveSpec } from "./curveSpec";
import { functionGeometry } from "./functionGeometry";

import type { FunctionStroke } from "./curveSpec";
import type { Plot } from "./plotModel";

export { functionColors, graphNumber, plotSize } from "./curveSpec";
export type { FunctionStroke } from "./curveSpec";

export const vegaFunctionSpec = (
  plot: Plot,
  color?: string,
  size?: typeof import("./plotModel").plotSize,
  stroke?: FunctionStroke,
) => curveSpec(functionGeometry(plot), plot, color, size, stroke);
