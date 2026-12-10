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
