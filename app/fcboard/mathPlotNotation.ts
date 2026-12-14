import { validateVisualization } from "@fcboard/fcboard/visualizationValidation";

import {
  compileExpression,
  defaultPlot,
  plotExpression,
  samplePlot,
} from "./math";
import { mathNotation, unwrapMathColumn } from "./mathNotation";
import { normalizeFunctionLatex } from "./latexCalculation";
import { standardFunction } from "./plotModel";
import { functionGeometry } from "./functionGeometry";

import type { Plot } from "./math";

export { functionGeometry };

export const prepareFunctionPlot = () => {
  compileExpression("x");
};

/** This is the only function schema accepted from a model or command. No image/point data. */
export const validatedPlot = (value: Record<string, unknown>): Plot => {
  if (
    typeof value.expression !== "string" ||
    (value.surface !== undefined && typeof value.surface !== "boolean")
  ) {
    throw new Error("Invalid function expression");
  }
  const expression = plotExpression(mathNotation(value.expression));
  const surface = value.surface === true;
  const relation = value.relation;
  if (
    relation !== undefined &&
    (![">", ">=", "<", "<="].includes(String(relation)) || surface)
  ) {
    throw new Error("Unsupported inequality");
  }
  // A 2D graph has one independent variable. Never silently set y/z to zero.
  if (surface ? /\bz\b/.test(expression) : /\b[yz]\b/.test(expression)) {
    throw new Error("Unsupported independent variable");
  }
  // The renderer already has exact evaluators for these complete 2D
  // expressions. Do not initialize the symbolic parser to compile them again.
  const analytic = !surface && !relation && standardFunction(expression);
  if (!analytic) {
    compileExpression(expression);
  }
  const plot: Plot = {
    ...defaultPlot,
    expression,
    surface,
    ...(relation ? { relation: relation as Plot["relation"] } : {}),
  };
  for (const key of ["x", "y", "z", "a", "b", "c", "range"] as const) {
    if (value[key] !== undefined) {
      const number = value[key];
      if (
        typeof number !== "number" ||
        !Number.isFinite(number) ||
        Math.abs(number) > 1000 ||
        (key === "range" && number <= 0)
      ) {
        throw new Error("Invalid function parameter");
      }
      plot[key] = number;
    }
  }
  if (value.view !== undefined) {
    const view = value.view as NonNullable<Plot["view"]> | null;
    if (
      surface ||
      relation ||
      !view ||
      ![view.left, view.right, view.bottom, view.top].every(
        (number) =>
          typeof number === "number" &&
          Number.isFinite(number) &&
          Math.abs(number) <= 1e6,
      ) ||
      view.right - view.left < 0.0001 ||
      view.right - view.left > 2000 ||
      view.top - view.bottom < 0.0001 ||
      view.top - view.bottom > 2000
    ) {
      throw new Error("Invalid function viewport");
    }
    plot.view = {
      left: view.left,
      right: view.right,
      bottom: view.bottom,
      top: view.top,
    };
  }
  if (typeof value.equation === "string" && value.equation.length <= 500) {
    const equation = mathNotation(value.equation);
    const sides = equation.match(/^([^=<>]+)=([^=<>]+)$/);
    if (sides && plotExpression(`(${sides[1]})-(${sides[2]})`) === expression) {
      plot.equation = equation;
    }
  }
  if (value.compare !== undefined) {
    if (
      !Array.isArray(value.compare) ||
      !value.compare.length ||
      value.compare.length > 2 ||
      surface ||
      relation
    ) {
      throw new Error("Invalid function comparison");
    }
    plot.compare = value.compare.map((expression) => {
      if (typeof expression !== "string") {
        throw new Error("Invalid comparison expression");
      }
      return validatedPlot({ ...plot, compare: undefined, expression })
        .expression;
    });
  }
  if (value.vegaMarks !== undefined) {
    const { spec } = validateVisualization({
      mode: "vega",
      spec: { marks: value.vegaMarks },
    });
    if (
      !Array.isArray(spec.marks) ||
      spec.marks.length !== 1 ||
      spec.marks[0]?.type !== "group" ||
      spec.marks[0]?.from?.facet?.data !== "curves" ||
      !Array.isArray(spec.marks[0]?.marks) ||
      spec.marks[0].marks[0]?.type !== "line"
    ) {
      throw new Error("Invalid Vega function marks");
    }
    const group = spec.marks[0];
    const facet = group.from.facet;
    const line = group.marks[0];
    const encode = line.encode?.update;
    if (
      group.marks.length !== 1 ||
      typeof facet.name !== "string" ||
      !Array.isArray(facet.groupby) ||
      !["series", "branch"].every((field) => facet.groupby.includes(field)) ||
      line.from?.data !== facet.name ||
      encode?.x?.scale !== "x" ||
      encode.x.field !== "x" ||
      encode?.y?.scale !== "y" ||
      encode.y.field !== "y" ||
      encode.stroke?.field !== "color"
    ) {
      throw new Error("Invalid Vega curve coordinates");
    }
    // Import only the supported curve binding. The board owns frame, interaction and sampling.
    plot.vegaMarks = [
      {
        type: "group",
        from: {
          facet: {
            name: facet.name,
            data: "curves",
            groupby: ["series", "branch"],
          },
        },
        marks: [
          {
            type: "line",
            from: { data: line.from.data },
            encode: {
              update: {
                x: { scale: encode.x.scale, field: encode.x.field },
                y: { scale: encode.y.scale, field: encode.y.field },
                stroke: { field: encode.stroke.field },
              },
            },
          },
        ],
      },
    ];
  }
  if (!surface && !relation && !plot.compare) {
    // Validate the domain once and keep the sampled branches for Vega.
    functionGeometry(plot);
  } else {
    samplePlot(plot);
  }
  return plot;
};

const functionDefinition =
  /^(y|z|f\s*x|[fgh]\s*\(\s*x(?:(?:,\s*y)|(?:\s*[+-]\s*\d+(?:\.\d+)?))?\s*\))\s*(>=|<=|>|<|=)\s*(.+)$/i;
const hasIndependentX = (text: string) =>
  /(?:^|[^a-z_])x(?![a-z_])/i.test(text);
const functionRows = (text: string) =>
  unwrapMathColumn(text)
    .split(/\r?\n|;|\s+(?=(?:y|[fgh]\s*\(\s*x\s*\))\s*[=＝])/i)
    .map((line) => line.trim())
    .filter(Boolean);

export const functionInkPlot = (text: string) => {
  if (text.length <= 500 && /\\[A-Za-z]/.test(text)) {
    text = functionRows(text)
      .map((line) =>
        /\\[A-Za-z]/.test(line) ? normalizeFunctionLatex(line) : line,
      )
      .join("\n");
  }
  return localFunctionResult(text).plot;
};

export const localFunctionResult = (
  text: string,
): { kind: "function"; plot: Plot } => {
  const definitions = functionRows(text);
  if (
    definitions.length > 1 &&
    definitions.every((line) => functionDefinition.test(mathNotation(line)))
  ) {
    if (definitions.length > 3) {
      throw new Error("Compare at most three functions");
    }
    const plots = definitions.map((line) => localFunctionResult(line).plot);
    if (plots.some((plot) => plot.surface || plot.relation)) {
      throw new Error("Only 2D functions can share a graph");
    }
    return {
      kind: "function",
      plot: validatedPlot({
        ...plots[0],
        compare: plots.slice(1).map((plot) => plot.expression),
      }),
    };
  }
  const input = mathNotation(text);
  const definition = input.match(functionDefinition);
  let expression = definition ? definition[3] : input;
  const shift = definition?.[1].match(
    /^[fgh]\s*\(\s*x\s*([+-])\s*(\d+(?:\.\d+)?)\s*\)$/i,
  );
  if (shift) {
    const offset = Number(`${shift[1]}${shift[2]}`);
    expression = expression.replace(
      /(^|[^a-z_])x(?![a-z_])/g,
      `$1(x-(${offset}))`,
    );
  }
  const equation = !definition && input.match(/^([^=<>]+)=([^=<>]+)$/);
  if (equation) {
    // Plot the residual; its x-axis intersections satisfy the original equation.
    expression = `(${equation[1]})-(${equation[2]})`;
  }
  if (!definition && !hasIndependentX(expression)) {
    throw new Error("No explicit function");
  }
  const plot = validatedPlot({
    expression,
    surface: !!definition && /^(z|[fgh]\s*\(\s*x\s*,)/i.test(definition[1]),
    ...(definition && definition[2] !== "=" ? { relation: definition[2] } : {}),
  });
  return {
    kind: "function",
    plot: equation ? { ...plot, equation: input } : plot,
  };
};
