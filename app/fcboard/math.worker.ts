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
      const { functionInkPlot } = await plotting();
      self.postMessage({ started: true });
      self.postMessage({ plot: functionInkPlot(input.functionLatex) });
    } else {
      const [{ calculateLocal }, { prepareComputeEngine }] = await Promise.all([
        computation(),
        import("./latexCalculation"),
      ]);
      prepareComputeEngine();
      self.postMessage({ started: true });
      self.postMessage({
        answer: calculateLocal(
          "latex" in input ? input.latex : input.expression,
          true,
        ),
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
