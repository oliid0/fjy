import { calculateLocal, prepareCalculation } from "./mathCalculation";
import { evaluateNumericCalculation } from "./calculationSyntax";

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
  } catch (error) {
    // The finite-value engine cannot represent e.g. an indefinite integral.
    // Use the same bounded symbolic syntax as a handwritten plain-text request.
    const prepared = prepareCalculation(latex);
    if (prepared.node && !prepared.symbolic) {
      throw error;
    }
    return calculateLocal(latex);
  }
};

self.onmessage = async (
  event: MessageEvent<{ expression?: string; latex?: string }>,
) => {
  try {
    const answer =
      typeof event.data.latex === "string"
        ? await evaluateLatex(event.data.latex)
        : await scientific(event.data.expression || "");
    self.postMessage({ answer });
  } catch (failure) {
    self.postMessage({
      error: failure instanceof Error ? failure.message : String(failure),
    });
  }
};
