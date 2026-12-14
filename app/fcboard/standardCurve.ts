import { sampleCurve } from "./curveSampling";
import { functionView, sampledPlots, standardFunction } from "./plotModel";

import type { Plot, GraphIntersection } from "./plotModel";
import type { CurveView } from "./curveSampling";

export const sampleStandardCurve = (
  expression: string,
  view: CurveView,
  shift: number,
) => {
  const analytic = standardFunction(expression);
  if (analytic) {
    return sampleCurve(
      (x) => analytic.value(x) + shift,
      (left, right) => {
        const interval = analytic.range(left, right);
        return interval
          ? [interval[0] + shift, interval[1] + shift]
          : undefined;
      },
      view,
    );
  }
};

export const standardGeometry = (plot: Plot) => {
  const prepared = sampledPlots.get(plot);
  if (prepared) {
    return prepared;
  }
  const lines = sampleStandardCurve(
    plot.expression,
    functionView(plot),
    plot.z,
  );
  if (!lines || (!lines.length && !plot.view)) {
    throw new Error("No real-valued plot in this range");
  }
  const data = {
    curves: [{ expression: plot.expression, lines }],
    intersections: [] as GraphIntersection[],
  };
  sampledPlots.set(plot, data);
  return data;
};
