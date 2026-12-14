import { calculateLocal as calculate } from "./mathCalculation";

import { compileExpression, samplePlot, sampleInequality } from "./math";
import { recognizeMath } from "./mathRecognition";
import {
  functionInkPlot,
  localFunctionResult,
  validatedPlot,
} from "./mathPlotNotation";
import { vegaFunctionSpec } from "./vegaFunctionGraph";
import { repairMathInk } from "./mathNotation";
import { standardInkPlot } from "./plotModel";
import { standardGeometry } from "./standardCurve";
import { functionGeometry } from "./functionGeometry";
import { saveSettings, defaults } from "./settings";
import * as ai from "./ai";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

it.each([
  ["6+7=", "13"],
  ["12÷3=", "4"],
  ["11\n+11\n----", "22"],
  ["11\n-2\n----", "9"],
  ["11\n×2\n----", "22"],
  ["12\n÷3\n----", "4"],
  ["sin30度=", "0.5"],
  ["1.2+1.3=", "2.5"],
  ["1/2+1/2=", "1"],
  ["log2 4=", "2"],
  ["2^2=", "4"],
  ["6x3=", "18"],
  ["0.25 x 4", "1"],
  ["12\nx3\n----", "36"],
  ["ln(1)", "0"],
  ["log(8,2)", "3"],
  ["65×3+12=", "207"],
  ["0.1+0.2", "0.3"],
  ["9007199254740993+1", "9007199254740994"],
  ["2**3", "8"],
  ["2^-3", "0.125"],
  ["7 % 3", "1"],
  [String.raw`50\%+2`, "2.5"],
  [String.raw`100+10\%`, "100.1"],
  [String.raw`7 \pmod{3}`, "1"],
  ["5!", "120"],
  [String.raw`\vert -5\vert`, "5"],
  [String.raw`\sqrt[3]{27}`, "3"],
  [String.raw`\frac{1}{\frac{2}{3}}`, "1.5"],
  [String.raw`\log_{2}(8)`, "3"],
  [String.raw`\sin^{-1}(1)`, "1.5707963267948966192313216916398"],
  [String.raw`\lim_{x\to 0} \frac{\sin(x)}{x}`, "1"],
  [String.raw`\frac{d}{dx}(x^2)`, "2x"],
  [String.raw`\int_{0}^{2} x \, dx`, "2"],
  [String.raw`\int x \, dx`, "1/2 * x^2 + C"],
  [String.raw`\sum_{i=1}^{5} i`, "15"],
  [String.raw`\prod_{i=1}^{5} i`, "120"],
  ["123\n+ 45\n----", "168"],
  ["det([1,2;3,4])", "-2"],
  ["[1,2;3,4]*[1;2]", "[[5],[11]]"],
  [String.raw`\begin{bmatrix}1&2\\3&4\end{bmatrix}+[1,1;1,1]`, "[[2,3],[4,5]]"],
  ["x^2-4=0", "x = 2, -2"],
  ["x+y=3\nx-y=1", "x = 2, y = 1"],
])("locally evaluates %s", (input, expected) =>
  expect(calculate(input)).toBe(expected),
);

it.each([
  "lnx",
  "sinx",
  "x^2",
  "1/x",
  "1/0",
  "0/0",
  "1\n2",
  String.raw`\frac{1}{}`,
  "sin(x)=0",
  "x+y=1",
  "[1,2;3]",
  "zeros(999999)",
  'evaluate("1+1")',
  "x.constructor",
  "2^(2^1000)",
  "defint(1/x^2,-1,1,x)",
  "defint(1/x,-1,1,x)",
  "defint(log(x),-1,1,x)",
  "sum(x,x,1,1000000)",
  "limit(abs(x)/x,x,0)",
])("withholds unsupported or invalid mathematics: %s", (input) => {
  expect(() => calculate(input)).toThrow();
});

it("splits a narrow pole between sample points even when its amplitude is small", () => {
  const pole = 0.0123;
  const lines = samplePlot(
    validatedPlot({ expression: `1/(100000*(x-${pole}))` }),
  );
  expect(lines.length).toBeGreaterThan(1);
  expect(
    lines.some((line) => line[0][0] < pole && line[line.length - 1][0] > pole),
  ).toBe(false);
});

it.each([
  "lnx",
  "sinx",
  "x^2",
  "1/x",
  "fx=x+1",
  "fx=1/x^2+x",
  "fx=1/x²+x",
  "f x = x^2",
  "f ( x ) = sin(x)",
  "f(x-1)=x^2",
  "x^2+1/x-1=0",
  "y=sin(x)",
  "y=cos(x)",
  "y=tan(x)",
  "y=arcsin(x)",
  "y=log_2(x)",
  "y=e^x",
  "y=2^x",
  String.raw`y=\sqrt{x}`,
  "f(x,y)=sin(x)*cos(y)",
])("generates finite local geometry for %s", (input) => {
  const result = localFunctionResult(input);
  expect(result.kind).toBe("function");
  if (result.kind === "function") {
    const lines = samplePlot(result.plot);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.flat(2).every(Number.isFinite)).toBe(true);
    if (input === "y=tan(x)") {
      for (const line of lines) {
        for (const pole of [-3, -1, 1, 3].map((n) => (n * Math.PI) / 2)) {
          expect(line[0][0] < pole && line[line.length - 1][0] > pole).toBe(
            false,
          );
        }
      }
    }
  }
});

it.each([
  ["lnx", 1, 0],
  ["sinx", Math.PI / 2, 1],
  ["sinx^2", 2, Math.sin(4)],
  ["Sin x^2", 2, Math.sin(4)],
  [String.raw`\sin^{2}{x}`, 2, Math.sin(2) ** 2],
  [String.raw`\log_{2}{x}`, 4, 2],
  [String.raw`y=\log_{3} x`, 9, 2],
  [String.raw`\sin x^{2}`, 2, Math.sin(4)],
  [String.raw`\sin^{2} x`, 2, Math.sin(2) ** 2],
  [String.raw`\arcsin x`, 0.5, Math.asin(0.5)],
  [String.raw`\cot x`, 1, 1 / Math.tan(1)],
  [String.raw`\sec x`, 1, 1 / Math.cos(1)],
  [String.raw`\csc x`, 1, 1 / Math.sin(1)],
  ["2x+1", 2, 5],
  ["g(x)＝2x+1", 2, 5],
  ["h(x+1)=x^2", 2, 1],
  ["g(x-1)=2x", 2, 6],
  ["f(x-1)=x^2", 2, 9],
  ["f(x+1)=x^2", 2, 1],
  ["x^2+1/x-1=0", 2, 3.5],
])(
  "preserves the mathematical value of function pen input %s",
  (input, x, expected) => {
    const result = localFunctionResult(input as string);
    expect(result.kind).toBe("function");
    if (result.kind === "function") {
      expect(
        compileExpression(result.plot.expression).evaluate({ x }),
      ).toBeCloseTo(expected as number, 10);
    }
  },
);

it("shades the requested side of an inequality using local coordinates", () => {
  for (const relation of [">", ">=", "<", "<="] as const) {
    const plot = validatedPlot({ expression: "2*x+1", relation });
    const polygons = sampleInequality(plot);
    expect(polygons.length).toBeGreaterThan(0);
    expect(
      polygons.flat().every(([x, y]) => Math.abs(x) <= 10 && Math.abs(y) <= 10),
    ).toBe(true);
    const edge = polygons[0][polygons[0].length - 2][1];
    expect(edge).toBe(relation.startsWith(">") ? -10 : 10);
  }
  expect(localFunctionResult("y ≥ 2x+1")).toMatchObject({
    kind: "function",
    plot: { relation: ">=", expression: "2x+1" },
  });
});

it("never calls AI for a supported local formula", async () => {
  const cloud = vi.spyOn(ai, "chat");
  expect(
    await recognizeMath("0.1+0.2", "calculation", new AbortController().signal),
  ).toMatchObject({ answer: "0.3" });
  await recognizeMath("y=x^2", "function", new AbortController().signal);
  expect(cloud).not.toHaveBeenCalled();
});

it("leaves ambiguous OCR text to the pen's image fallback even in cloud mode", async () => {
  saveSettings({ ...defaults, apiKey: "key" }, false);
  const cloud = vi.spyOn(ai, "chat");
  await expect(
    recognizeMath("y=sine(x)+2", "function", new AbortController().signal),
  ).rejects.toThrow();
  expect(cloud).not.toHaveBeenCalled();
});

it("does not turn a configured AI key into an implicit math dependency", async () => {
  saveSettings({ ...defaults, apiKey: "configured" }, false);
  const cloud = vi.spyOn(ai, "chat");
  await expect(
    recognizeMath("unreadable", "function", new AbortController().signal),
  ).rejects.toThrow();
  expect(cloud).not.toHaveBeenCalled();
});

// The expected transcripts come from the supplied sheets at the recognition/engine boundary.
it.each([
  ["36×2−1=", "71"],
  ["1+1=", "2"],
  ["36×2=", "72"],
  ["15−6+2=", "11"],
  ["12\n×6\n----", "72"],
  ["11\n+2\n----", "13"],
  ["6÷2=", "3"],
  [String.raw`\sqrt{4}`, "2"],
  [String.raw`\log_2 4=`, "2"],
  ["2²=", "4"],
  ["3²=", "9"],
  ["5×6=", "30"],
  ["1+6−(2+3)=", "2"],
  ["6×6+7−2=", "41"],
  ["3×16+7=", "55"],
  ["35\n÷5\n----", "7"],
  [String.raw`\sin(30^\circ)=`, "1/2"],
])(
  "calculates the photographed arithmetic %s from its verified transcript",
  (input, expected) => {
    expect(calculate(input, true)).toBe(expected);
  },
);

it.each([
  ["y=x", (x: number) => x],
  ["y=x+2", (x: number) => x + 2],
  [String.raw`y=x^{2}`, (x: number) => x * x],
] as const)(
  "builds the measured Vega dataset for handwritten %s",
  (source, expected) => {
    const spec = vegaFunctionSpec(functionInkPlot(source));
    const curves = spec.data?.find((data) => data.name === "curves");
    expect(curves && "values" in curves).toBe(true);
    const values = (curves as { values: { x: number; y: number }[] }).values;
    expect(values.length).toBeGreaterThan(20);
    const interior = values.filter(({ y }) => Math.abs(y) < 10);
    expect(interior.length).toBeGreaterThan(20);
    for (const { x, y } of interior) {
      expect(y).toBeCloseTo(expected(x), 8);
    }
  },
);

it.each([
  ["y=x", true],
  ["y=x^2", true],
  ["y=1/x+x^2", false],
  ["y=sinx", true],
  ["y=lnx", true],
  ["y=sin(x^2)/(1+x^2)", false],
  ["y=abs(x)", false],
] as const)("preserves function pen geometry for %s", async (input, simple) => {
  const result = await recognizeMath(
    repairMathInk(input, "function"),
    "function",
    new AbortController().signal,
  );
  if (result.kind !== "function") {
    throw new Error("Missing function");
  }
  const args = {
    ...result.plot,
    quiet: true,
    sourceIds: ["handwriting"],
    sourceSignature: "input",
  };
  const quick = standardInkPlot(args);
  const full = functionGeometry(validatedPlot(args));
  expect(!!quick).toBe(simple);
  expect(full.curves[0].lines.length).toBeGreaterThan(0);
  if (quick) {
    expect(standardGeometry(quick)).toEqual(full);
  }
  if (input === "y=1/x+x^2") {
    expect(full.curves[0].lines.length).toBeGreaterThan(1);
    for (const branch of full.curves[0].lines) {
      expect(branch.every(([x]) => x < 0) || branch.every(([x]) => x > 0)).toBe(
        true,
      );
    }
  }
});

it.each([
  { view: null },
  { range: 0 },
  { x: 2 },
  { relation: ">=" },
  { surface: true },
  { compare: ["x^2"] },
  { vegaMarks: [] },
])(
  "preserves full validation for a customized standard expression %j",
  (extra) => {
    expect(standardInkPlot({ expression: "x", ...extra })).toBeUndefined();
  },
);
