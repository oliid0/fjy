import { calculateLocal, prepareCalculation } from "./mathCalculation";
import { evaluateNumericCalculation } from "./calculationSyntax";

import type { MathWorkerInput } from "./mathComputation";

const scientific = async (expression: string) => {
  const prepared = prepareCalculation(expression);
  if (prepared.node && /^[\d\s.eE+\-*/%()]+$/.test(prepared.expression)) {
    return evaluateNumericCalculation(prepared.node);
  }
  if (prepared.symbolic || !prepared.node) {
    return calculateLocal(expression);
  }
  // These mathjs LaTeX serializers have been checked against the pinned CE.
  // Other installed calculator operations (statistics, matrices, etc.) retain
  // mathjs evaluation, also inside this terminable worker.
  const supported = new Set([
    "sin",
    "cos",
    "tan",
    "asin",
    "acos",
    "atan",
    "sinh",
    "cosh",
    "tanh",
    "asinh",
    "acosh",
    "atanh",
    "cot",
    "sec",
    "csc",
    "sqrt",
    "cbrt",
    "abs",
    "log",
    "log2",
    "log10",
    "exp",
    "factorial",
    "combinations",
  ]);
  let compatible = true;
  prepared.node.traverse((node) => {
    if (
      node.type === "FunctionNode" &&
      !supported.has((node as import("mathjs").FunctionNode).fn.name)
    ) {
      compatible = false;
    }
  });
  return compatible
    ? (await import("./latexCalculation")).calculateLatex(prepared.node.toTex())
    : calculateLocal(expression);
};

const evaluateLatex = async (latex: string) => {
  const { calculateLatex } = await import("./latexCalculation");
  try {
    return calculateLatex(latex);
  } catch {
    // Use the same validated solver for LaTeX outside the native engine's domain.
    return calculateLocal(latex);
  }
};

self.onmessage = async (
  event: MessageEvent<
    MathWorkerInput | { prepare: "function" | "calculation" }
  >,
) => {
  const input = event.data;
  if ("prepare" in input) {
    const module =
      input.prepare === "function"
        ? import("./mathPlotNotation")
        : import("./latexCalculation");
    await module.catch(() => {});
    return;
  }
  try {
    if ("functionLatex" in input) {
      const { functionInkPlot } = await import("./mathPlotNotation");
      self.postMessage({ plot: await functionInkPlot(input.functionLatex) });
      return;
    }
    const answer =
      "latex" in input
        ? await evaluateLatex(input.latex)
        : await scientific(input.expression);
    self.postMessage({ answer });
  } catch (failure) {
    self.postMessage({
      error: failure instanceof Error ? failure.message : String(failure),
    });
  }
};
