import "../../packages/fcboard/vendor/vega/compatibility.js";

// WebView 95 needs structuredClone before the compute engine evaluates.
// eslint-disable-next-line import/order
import { compile, ComputeEngine, isFunction } from "@cortex-js/compute-engine";

import type { Expression, ExpressionInput } from "@cortex-js/compute-engine";

let engine: ComputeEngine | undefined;
const compute = () => (engine ||= new ComputeEngine({ precision: 32 }));
export const prepareComputeEngine = () => {
  compute();
};

export const normalizeFunctionLatex = (input: string): string => {
  const engine = compute();
  return engine.withTimeLimit(1800, () => {
    const expression = engine.parse(input, { form: "raw" });
    return expression.isValid ? expression.latex : input;
  });
};

type PlotVariable = "x" | "y" | "z" | "a" | "b" | "c";

export const compilePlotLatex = (latex: string) => {
  const engine = compute();
  return engine.withTimeLimit(1800, () => {
    engine.pushScope(
      engine.createScope({
        x: "real",
        y: "real",
        z: "real",
        a: "real",
        b: "real",
        c: "real",
      }),
    );
    try {
      const expression = engine.parse(latex);
      if (!expression.isValid) {
        throw new Error("Invalid plot expression");
      }
      const { run } = compile(expression, {
        to: "javascript",
        fallback: false,
      });
      if (!run) {
        throw new Error("Plot expression cannot be evaluated");
      }
      return {
        evaluate(scope: Partial<Record<PlotVariable, number>>) {
          const value = run(scope);
          return typeof value === "number" ? value : NaN;
        },
      };
    } finally {
      engine.popScope();
    }
  });
};

const solve = (equations: readonly Expression[]) => {
  const engine = compute();
  const names = [...new Set(equations.flatMap((line) => line.unknowns))].sort();
  if (
    equations.length > 3 ||
    names.length !== equations.length ||
    names.some((name) => !/^[xyz]$/.test(name))
  ) {
    throw new Error("Equation has no verified complete solution");
  }
  const residuals = equations.map((line) => {
    if (!isFunction(line, "Equal") || line.nops !== 2) {
      throw new Error("Expected two equation sides");
    }
    return engine.box(["Subtract", line.op1.json, line.op2.json]);
  });
  if (
    residuals.some((line) =>
      names.some((name) => {
        const coefficients = line.polynomialCoefficients(name);
        return (
          !coefficients ||
          (names.length === 1
            ? coefficients.length < 2 || coefficients.length > 3
            : coefficients.length > 2 ||
              (coefficients.length === 2 && !!coefficients[0]?.unknowns.length))
        );
      }),
    )
  ) {
    throw new Error("Unsupported automatic equation");
  }
  const satisfied = (assignment: Record<string, Expression>) =>
    residuals.every((line) => line.subs(assignment).evaluate().isEqual(0));
  if (names.length === 1) {
    const roots = residuals[0].polynomialRoots(names[0]);
    if (
      !roots?.length ||
      !roots.every((root) => satisfied({ [names[0]]: root }))
    ) {
      throw new Error("No verified real roots");
    }
    return `${names[0]} = ${[...roots]
      .sort((a, b) => b.re - a.re)
      .map(String)
      .join(", ")}`;
  }
  const result = engine
    .box(["List", ...equations.map((line) => line.json)])
    .solve(names);
  if (!result || Array.isArray(result)) {
    throw new Error("Equation system has no unique solution");
  }
  const assignment = result as Record<string, Expression>;
  if (names.some((name) => !assignment[name]) || !satisfied(assignment)) {
    throw new Error("Unverified equation solutions");
  }
  return names.map((name) => `${name} = ${assignment[name]}`).join(", ");
};

/** All calculator answers use one Compute Engine in the terminable worker. */
export const calculateLatex = (input: string, decimal = false): string => {
  if (!input.trim() || input.length > 2000 || /:=/.test(input)) {
    throw new Error("Invalid mathematical expression");
  }
  const engine = compute();
  return engine.withTimeLimit(1800, () => {
    const raw = engine.parse(
      input.replace(/\\(sin|cos|tan)\^\s*(?:\{\s*-1\s*\}|-1)/g, "\\arc$1"),
      { form: "raw" },
    );
    let count = 0;
    const inspect = (value: unknown, depth = 0) => {
      if (++count > 500 || depth > 40) {
        throw new Error("Mathematical expression is too large");
      }
      if (Array.isArray(value)) {
        if (
          /^(Assign|Declare|Set|Assume|Forget|Loop|While|If|Return|Break|Continue|Evaluate|Apply|Parse|Error)$/.test(
            String(value[0]),
          )
        ) {
          throw new Error("Unsupported calculation operation");
        }
        value.slice(1).forEach((child) => inspect(child, depth + 1));
        const limit = value[0] === "Power" ? 1000 : 200;
        const operands =
          value[0] === "Power"
            ? value.slice(2, 3)
            : ["Factorial", "Gamma", "Binomial"].includes(String(value[0]))
            ? value.slice(1)
            : [];
        for (const operand of operands) {
          const number = engine.box(operand as ExpressionInput);
          if (!number.unknowns.length) {
            const estimate = number.N();
            if (!estimate.isFinite || Math.abs(estimate.re) > limit) {
              throw new Error("Mathematical operation exceeds its size limit");
            }
          }
        }
      }
    };
    inspect(raw.json);
    const expression = raw.canonical;
    if (!expression.isValid) {
      throw new Error("Incomplete or ambiguous mathematical expression");
    }
    const equations =
      expression.operator === "Equal"
        ? [expression]
        : isFunction(expression, "List")
        ? expression.ops
        : [];
    if (
      equations.length &&
      equations.every((line) => line.operator === "Equal")
    ) {
      return solve(equations);
    }
    const result = expression.evaluate();
    const finite = (value: Expression): boolean => {
      const json = value.json;
      return Array.isArray(json) && json[0] === "List"
        ? json.length > 1 &&
            [...json].slice(1).every((cell) => finite(engine.box(cell)))
        : value.isFinite === true;
    };
    if (
      expression.operator === "D" ||
      (expression.operator === "Integrate" && expression.unknowns.length)
    ) {
      if (
        !result.isValid ||
        ["D", "Integrate"].includes(result.operator) ||
        result.unknowns.some((name) => !expression.unknowns.includes(name))
      ) {
        throw new Error("This symbolic result could not be verified");
      }
      return (
        result.toString() + (expression.operator === "Integrate" ? " + C" : "")
      );
    }
    if (expression.unknowns.length || result.unknowns.length) {
      throw new Error("Incomplete or ambiguous mathematical expression");
    }
    // Unknown functions can parse successfully. They must produce a finite
    // mathematical value before an answer may replace any source ink.
    const answer = finite(result) ? result : result.N();
    const approx = decimal || /\d\.\d/.test(input) ? answer.N() : answer;
    const text = (finite(approx) ? approx : answer).toString();
    if (!answer.isValid || !finite(answer) || !text || text.length > 4000) {
      throw new Error("This expression has no available finite result");
    }
    return text;
  });
};
