import { hasLatexMath, mathNotation } from "./mathNotation";
import { calculateAsync, requestMathWorker } from "./mathComputation";

import { defaultPlot, standardFunction } from "./plotModel";

import type { Plot } from "./math";

export type MathPenMode = "function" | "calculation";
export type MathResult =
  | { kind: "function"; plot: Plot }
  | {
      kind: "calculation";
      expression: string;
      answer: string;
      layout?: { mode: "column"; lines: number };
    };

/** Only verified local expressions reach the plotter or the calculation engine. */
export const recognizeMath = async (
  text: string,
  mode: MathPenMode,
  signal: AbortSignal,
): Promise<MathResult> => {
  signal.throwIfAborted();
  if (mode === "function") {
    const simple =
      text.length <= 40 && /^y\s*=\s*([^\s=]+)$/.exec(mathNotation(text));
    if (simple && standardFunction(simple[1])) {
      return { kind: mode, plot: { ...defaultPlot, expression: simple[1] } };
    }
    const plot =
      typeof Worker === "undefined"
        ? (await import("./mathPlotNotation")).functionInkPlot(text)
        : await requestMathWorker({ functionLatex: text }, "plot", signal);
    signal.throwIfAborted();
    return { kind: mode, plot };
  }
  const expression = hasLatexMath(text) ? text.trim() : mathNotation(text);
  return {
    kind: mode,
    expression,
    answer: await calculateAsync(expression, signal),
  };
};
