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
  const match = /^(-?)x(?:\^([1-9]))?([+-]\d)?$/.exec(expression);
  if (!match) {
    return;
  }
  const exponent = Number(match[2] || 1);
  const coefficient = match[1] ? -1 : 1;
  const constant = Number(match[3] || 0);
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
