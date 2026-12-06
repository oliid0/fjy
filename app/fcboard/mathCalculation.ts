import { prepareCalculation } from "./calculationSyntax";
import { calculateLatex } from "./latexCalculation";
import { continuousMathRange } from "./mathDomain";
import { hasLatexMath, unwrapMathColumn } from "./mathNotation";

import type { ArrayNode, FunctionNode, MathNode, SymbolNode } from "mathjs";

export { prepareCalculation } from "./calculationSyntax";

const engineNames: Record<string, string> = {
  atan2: "Arctan2",
  asinh: "Arsinh",
  acosh: "Arcosh",
  atanh: "Artanh",
  conj: "Conjugate",
  re: "Real",
  im: "Imaginary",
  arg: "Argument",
  inv: "Inverse",
  std: "StandardDeviation",
  mean: "Mean",
  median: "Median",
  variance: "Variance",
  gcd: "GCD",
  lcm: "LCM",
  hypot: "Hypot",
  round: "Round",
  floor: "Floor",
  ceil: "Ceil",
  sign: "Sign",
  min: "Min",
  max: "Max",
  trace: "Trace",
  transpose: "Transpose",
  cross: "Cross",
  dot: "Dot",
  mod: "Mod",
};

export const mathNodeLatex = (node: MathNode): string =>
  node.toTex({
    handler: (part: MathNode) => {
      if (
        part.type === "SymbolNode" &&
        /^[abcxyz]$/.test((part as SymbolNode).name)
      ) {
        return ` ${(part as SymbolNode).name}`;
      }
      if (part.type === "ArrayNode") {
        return `\\left[${(part as ArrayNode).items
          .map(mathNodeLatex)
          .join(",")}\\right]`;
      }
      if (part.type !== "FunctionNode") {
        return;
      }
      const { fn, args } = part as FunctionNode;
      const name = fn.name;
      const [body, a, b, c] = args.map(mathNodeLatex);
      switch (name) {
        case "diff":
          return `\\frac{\\mathrm{d}}{\\mathrm{d}${a}}\\left(${body}\\right)`;
        case "integrate":
          return `\\int ${body}\\,\\mathrm{d}${a}`;
        case "defint":
          return `\\int_{${a}}^{${b}} ${body}\\,\\mathrm{d}${c}`;
        case "limit":
          return `\\lim_{${a}\\to${b}}${body}`;
        case "sum":
        case "product":
          return `\\${
            name === "sum" ? "sum" : "prod"
          }_{${a}=${b}}^{${c}}${body}`;
        case "solve":
          return `${body}=0`;
        case "permutations":
          return `(${a})!\\cdot\\binom{${body}}{${a}}`;
        case "combinationsWithRep":
          return `\\binom{(${body})+(${a})-1}{${a}}`;
        case "log1p":
          return `\\ln(1+(${body}))`;
        case "expm1":
          return `e^{${body}}-1`;
        default:
          return engineNames[name]
            ? `\\operatorname{${engineNames[name]}}(${args
                .map(mathNodeLatex)
                .join(",")})`
            : undefined;
      }
    },
  });

/** Text/ink notation is normalized once. All evaluation uses Compute Engine. */
export const calculateLocal = (input: string, exact = false): string => {
  const cleaned = input
    .trim()
    .replace(/^\$\$?|\$\$?$/g, "")
    .replace(/\s*[=＝]\s*$/, "");
  if (
    hasLatexMath(cleaned) &&
    unwrapMathColumn(cleaned) === cleaned &&
    !/\[[^\]]*;[^\]]*\]/.test(cleaned)
  ) {
    return calculateLatex(cleaned.replace(/[÷∕／]/g, "\\div "), !exact);
  }
  const { expression, node } = prepareCalculation(cleaned);
  if (
    node?.type === "FunctionNode" &&
    (node as FunctionNode).fn.name === "defint"
  ) {
    const [body, low, high, variable] = (node as FunctionNode).args;
    const left = Number(calculateLatex(mathNodeLatex(low), true));
    const right = Number(calculateLatex(mathNodeLatex(high), true));
    if (
      !Number.isFinite(left) ||
      !Number.isFinite(right) ||
      !/^[xyz]$/.test(variable.toString()) ||
      !continuousMathRange(body, {
        [variable.toString()]: [Math.min(left, right), Math.max(left, right)],
      })
    ) {
      throw new Error("Integral crosses an undefined range");
    }
  }
  const latex = node
    ? mathNodeLatex(node)
    : `\\begin{aligned}${expression
        .split(";")
        .map((row) =>
          row
            .split("=")
            .map((side) => mathNodeLatex(prepareCalculation(side, true).node!))
            .join("="),
        )
        .join("\\\\")}\\end{aligned}`;
  return calculateLatex(latex, !exact);
};
