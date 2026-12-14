import { standardFunction } from "./plotModel";
import { exactIntegerResult } from "./exactArithmetic";

import type { MathWorkerInput } from "./mathComputation";

const computation = () => import("./mathCalculation");
const plotting = () => import("./mathPlotNotation");

self.onmessage = async (
  event: MessageEvent<
    MathWorkerInput | { prepare: "function" | "calculation" }
  >,
) => {
  const input = event.data;
  try {
    if ("prepare" in input) {
      if (input.prepare === "function") {
        (await plotting()).prepareFunctionPlot();
      } else {
        const [{ prepareComputeEngine }] = await Promise.all([
          import("./latexCalculation"),
          computation(),
        ]);
        prepareComputeEngine();
      }
    } else if ("functionLatex" in input) {
      const { functionInkPlot, functionGeometry } = await plotting();
      self.postMessage({ started: true });
      const plot = functionInkPlot(input.functionLatex);
      // Validation has already sampled the curve. Send those same branches
      // to the board instead of compiling the formula again on its UI thread.
      if (
        !plot.surface &&
        !plot.relation &&
        !plot.compare &&
        !plot.equation &&
        !standardFunction(plot.expression)
      ) {
        self.postMessage({ plot, geometry: functionGeometry(plot) });
      } else {
        self.postMessage({ plot });
      }
    } else {
      const expression = "latex" in input ? input.latex : input.expression;
      const exact = exactIntegerResult(expression);
      if (exact !== undefined) {
        self.postMessage({ started: true });
        self.postMessage({ answer: exact });
        return;
      }
      const [{ calculateLocal }, { prepareComputeEngine }] = await Promise.all([
        computation(),
        import("./latexCalculation"),
      ]);
      prepareComputeEngine();
      self.postMessage({ started: true });
      self.postMessage({
        answer: calculateLocal(expression, true),
      });
    }
  } catch (failure) {
    if (!("prepare" in input)) {
      self.postMessage({
        error: failure instanceof Error ? failure.message : String(failure),
      });
    }
  }
};
