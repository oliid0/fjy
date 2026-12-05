import { mathNotation } from "./mathNotation";
import { calculateAsync, requestMathWorker } from "./mathComputation";
import { functionInkPlot } from "./mathPlotNotation";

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
    const plot =
      typeof Worker === "undefined"
        ? await functionInkPlot(text)
        : await requestMathWorker({ functionLatex: text }, "plot", signal);
    signal.throwIfAborted();
    return { kind: mode, plot };
  }
  const expression = /\\[A-Za-z]+/.test(text)
    ? text.trim()
    : mathNotation(text);
  return {
    kind: mode,
    expression,
    answer: await calculateAsync(expression, signal),
  };
};
