import { repairMathInk, hasLatexMath, mathNotation } from "./mathNotation";
import { exactIntegerResult } from "./exactArithmetic";

const channel = {
  onmessage: undefined as ((event: MessageEvent) => Promise<void>) | undefined,
  postMessage: vi.fn(),
};

beforeAll(async () => {
  vi.stubGlobal("self", channel);
  await import("./math.worker");
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => channel.postMessage.mockClear());

it.each([
  [{ expression: "2+2=" }, "4"],
  [{ expression: "sin30°" }, "1/2"],
  [{ expression: "sin30度=" }, "1/2"],
  [{ expression: "log2 4=" }, "2"],
  [{ expression: "23+4+4=" }, "31"],
  [{ expression: "1+1+1+1+1=" }, "5"],
  [{ latex: String.raw`\sin 30^{\circ}` }, "1/2"],
  [{ expression: "1^{2}" }, "1"],
  [{ latex: String.raw`\sqrt{1}` }, "1"],
  [{ expression: "1.1 + 0.9" }, "2"],
  [{ expression: "1/2 + 1/2" }, "1"],
  [{ latex: String.raw`\log_{2}4` }, "2"],
  [{ latex: String.raw`\int x\,dx` }, "1/2 * x^2 + C"],
  [{ latex: String.raw`\frac{x}{2}=3` }, "x = 6"],
  [{ expression: "2^12" }, "4096"],
  [{ expression: "cos90°" }, "0"],
  [{ expression: "log_3(9)" }, "2"],
  [{ expression: "2^sqrt(4)" }, "4"],
  [{ expression: "permutations(6,2)" }, "30"],
  [{ expression: "std([1,2,3])" }, "1"],
  [{ expression: "diff(x^2,x)" }, "2x"],
  [{ expression: "1/3" }, "1/3"],
  [{ expression: "det([1,2;3,4])" }, "-2"],
  [{ latex: String.raw`\frac{1}{\sqrt{4}}` }, "1/2"],
])("calculates through the real worker handler: %j", async (data, answer) => {
  await channel.onmessage!({ data } as MessageEvent);
  expect(channel.postMessage).toHaveBeenCalledWith({ answer });
});

it.each([
  { expression: "tan90°" },
  { expression: "2^(2^1000)" },
  { latex: String.raw`\frac{1}{}` },
  { latex: String.raw`\int_0^1 \frac{1}{x}\,dx` },
])("returns a failure without a guessed answer for %j", async (data) => {
  await channel.onmessage!({ data } as MessageEvent);
  expect(channel.postMessage).toHaveBeenCalledWith({
    error: expect.any(String),
  });
});

it("natively parses LaTeX operators before sampling a function", async () => {
  await channel.onmessage!({
    data: { functionLatex: String.raw`y=\operatorname{sin}\left(x\right)` },
  } as MessageEvent);
  expect(channel.postMessage).toHaveBeenCalledWith({
    plot: expect.objectContaining({ expression: "sin(x)" }),
  });
});

it("returns a renderable identity function through the real worker handler", async () => {
  await channel.onmessage!({ data: { functionLatex: "y=x" } } as MessageEvent);
  expect(channel.postMessage).toHaveBeenCalledWith({
    plot: expect.objectContaining({ expression: "x", surface: false }),
  });
});

it.each([
  ["2+2=", "4"],
  ["2+2-(1+20)=", "-17"],
  ["2^2=", "4"],
  ["√4=", "2"],
  ["4÷2=", "2"],
  ["2.1+2.9=", "5"],
  ["1/2+1/2=", "1"],
  ["sin30度=", "1/2"],
])(
  "keeps the result after ink normalization and worker evaluation for %s",
  async (input, answer) => {
    const text = repairMathInk(input, "calculation");
    const data = hasLatexMath(text)
      ? { latex: text.replace(/=\s*$/, "") }
      : { expression: mathNotation(text) };
    await channel.onmessage!({ data } as MessageEvent);
    expect(channel.postMessage).toHaveBeenCalledWith({ answer });
  },
);

it.each([
  ["2+2-(1+20)=", "-17"],
  ["2.1+2.9=", "5"],
  ["1/2+1/2=", "1"],
  ["(7-9)*6/3=", "-4"],
  ["2+3*4-8/2", "10"],
  ["2^2", "4"],
  [String.raw`\sqrt{4}`, "2"],
  ["0/5", "0"],
])(
  "resolves %s without loading the symbolic worker modules",
  (input, expected) => {
    expect(exactIntegerResult(input)).toBe(expected);
  },
);

it.each([
  "2^1000",
  "0^0",
  "2**3",
  "1/0",
  "1/3",
  "4.3-4",
  "1 2",
  "12.3.4",
  "2+2)",
  "sqrt(2)",
  "1+2=4",
  "3=4=",
  "99999999^8",
  "sin30°",
  "1+2\n3",
])(
  "leaves ambiguous or non-integral input %s to the general engine",
  (input) => {
    expect(exactIntegerResult(input)).toBeUndefined();
  },
);
