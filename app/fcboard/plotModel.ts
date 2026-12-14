export const normalizeExpression = (text: string) =>
  text
    .trim()
    .replace(/＝/g, "=")
    .replace(/[×·]/g, "*")
    .replace(/÷/g, "/")
    .replace(/[−–]/g, "-")
    .replace(/π/g, "pi")
    .replace(/²/g, "^2")
    .replace(/³/g, "^3")
    .replace(/\s*=\s*$/, "");

export type Plot = {
  expression: string;
  vegaMarks?: import("vega").Spec["marks"];
  equation?: string;
  compare?: string[];
  surface: boolean;
  x: number;
  y: number;
  z: number;
  a: number;
  b: number;
  c: number;
  range: number;
  relation?: ">" | ">=" | "<" | "<=";
  view?: { left: number; right: number; bottom: number; top: number };
};
export const defaultPlot: Plot = {
  expression: "x+1",
  surface: false,
  x: 0,
  y: 0,
  z: 0,
  a: 1,
  b: 1,
  c: 0,
  range: 10,
};

export const plotExpression = (input: string) =>
  normalizeExpression(input).replace(/^\s*(?:[yz]|f\(x(?:,y)?\))\s*=\s*/i, "");

export const project3D = (x: number, y: number, z: number) => [
  (x - y) * 0.7,
  (x + y) * 0.3 - z,
];

export const functionView = (plot: Plot) =>
  plot.view || {
    left: plot.x - plot.range,
    right: plot.x + plot.range,
    bottom: -plot.range,
    top: plot.range,
  };

export const plotSize = { width: 500, height: 440 };

// These expressions have an exact numeric value and a continuous interval
// on the real axis, including across the turning point of an even power.
export const explicitPolynomial = (expression: string) => {
  const match = /^(-?)x(?:\^(?:([1-9])|\(([1-9])\)))?([+-]\d)?$/.exec(
    expression,
  );
  if (!match) {
    return;
  }
  const exponent = Number(match[2] || match[3] || 1);
  const coefficient = match[1] ? -1 : 1;
  const constant = Number(match[4] || 0);
  const value = (x: number) => coefficient * x ** exponent + constant;
  return {
    value,
    range(left: number, right: number): [number, number] {
      const a = value(left);
      const b = value(right);
      if (exponent % 2 === 0 && left < 0 && right > 0) {
        return [Math.min(a, b, constant), Math.max(a, b, constant)];
      }
      return [Math.min(a, b), Math.max(a, b)];
    },
  };
};

export const standardFunction = (expression: string) => {
  if (expression === "log(x)") {
    return {
      value: Math.log,
      range(left: number, right: number): [number, number] | undefined {
        return left > 0 ? [Math.log(left), Math.log(right)] : undefined;
      },
    };
  }
  if (expression === "sin(x)") {
    return {
      value: Math.sin,
      range(left: number, right: number): [number, number] {
        const a = Math.sin(left);
        const b = Math.sin(right);
        const includes = (offset: number) =>
          Math.ceil((left - offset) / (2 * Math.PI)) <=
          Math.floor((right - offset) / (2 * Math.PI));
        return [
          includes(-Math.PI / 2) ? -1 : Math.min(a, b),
          includes(Math.PI / 2) ? 1 : Math.max(a, b),
        ];
      },
    };
  }
  return explicitPolynomial(expression);
};

export type GraphCurve = { expression: string; lines: number[][][] };
export type GraphIntersection = {
  x: number;
  y: number;
  label: string;
  functions: number[];
};
export type Geometry = {
  curves: GraphCurve[];
  intersections: GraphIntersection[];
};

// A calculation belongs to a single recognition request. Neither JSON commands
// nor a restored file can supply sampled points or override the validated plot.
const samplesByRequest = new WeakMap<
  AbortSignal,
  { expression: string; geometry: Geometry }
>();
export const sampledPlots = new WeakMap<Plot, Geometry>();
export const saveWorkerCurve = (
  signal: AbortSignal,
  plot: Plot,
  geometry: Geometry,
) => {
  samplesByRequest.set(signal, { expression: plot.expression, geometry });
};

// These are the only non-plot fields of a pen command. Custom parameters,
// marks and multiple curves must pass the full schema validation.
const penFields = new Set([
  "expression",
  "sourceIds",
  "sourceSignature",
  "quiet",
  "signal",
]);
export const standardInkPlot = (
  args: Record<string, unknown>,
): Plot | undefined => {
  const sample =
    args.signal instanceof AbortSignal
      ? samplesByRequest.get(args.signal)
      : undefined;
  const prepared =
    sample?.expression === args.expression ? sample?.geometry : undefined;
  if (
    typeof args.expression !== "string" ||
    (!prepared && !standardFunction(args.expression))
  ) {
    return;
  }
  for (const key of Object.keys(args)) {
    if (
      !penFields.has(key) &&
      (!Object.hasOwn(defaultPlot, key) ||
        args[key] !== defaultPlot[key as keyof Plot])
    ) {
      return;
    }
  }
  const plot = { ...defaultPlot, expression: args.expression };
  if (prepared) {
    sampledPlots.set(plot, prepared);
  }
  return plot;
};
