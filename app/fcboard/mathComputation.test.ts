import {
  calculateAsync,
  prepareMathWorker,
  releaseMathWorker,
} from "./mathComputation";
import { recognizeMath } from "./mathRecognition";
import { calculateLocal } from "./mathCalculation";
import { defaultPlot, standardInkPlot } from "./plotModel";
import { standardGeometry } from "./standardCurve";

afterEach(() => {
  releaseMathWorker();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const worker = () => {
  const instance = {
    onmessage: undefined as ((event: MessageEvent) => void) | undefined,
    onerror: undefined as (() => void) | undefined,
    postMessage: vi.fn(),
    terminate: vi.fn(),
  };
  const create = vi.fn(() => {
    return instance;
  });
  vi.stubGlobal("Worker", create);
  return { instance, create };
};

it.each([
  ["23+4+4=", "31"],
  ["1+1+1+1+1=", "5"],
  ["2+3*4-8/2=", "10"],
  ["(23+4+4)/2=", "31/2"],
  ["1+2-（2+2）=", "-1"],
  ["1*2/2=*", "1"],
  ["*1+1=*", "2"],
  [`${Array(30).fill("1").join("+")}=`, "30"],
])(
  "sends the complete arithmetic chain %s through the calculation worker",
  async (input, answer) => {
    const { instance } = worker();
    const result = calculateAsync(input);
    expect(instance.postMessage).toHaveBeenCalledWith({ expression: input });
    instance.onmessage?.({
      data: { answer: calculateLocal(input, true) },
    } as MessageEvent);
    await expect(result).resolves.toBe(answer);
  },
);

it.each([
  "2+2=",
  "2*2=",
  "12×3=",
  "0-9=",
  "-2+-3",
  "9999*9999",
  "2-2=",
  "12÷3=",
  "14/2",
  "15∕3",
  "23\n+12",
  "11\n×2",
])(
  "returns the exact symbolic result for short integer arithmetic %s while the worker is cold",
  async (input) => {
    const { create } = worker();
    await expect(calculateAsync(input)).resolves.toBe(
      calculateLocal(input, true),
    );
    expect(create).not.toHaveBeenCalled();
  },
);

it("reuses the same worker for decimal arithmetic and differentiation", async () => {
  vi.useFakeTimers();
  const { instance, create } = worker();
  const decimal = calculateAsync("0.1+0.2");
  instance.onmessage?.({ data: { answer: "0.3" } } as MessageEvent);
  await expect(decimal).resolves.toBe("0.3");
  const answer = calculateAsync("diff(x^2,x)");
  expect(create).toHaveBeenCalledWith(expect.any(URL), { type: "module" });
  expect(create).toHaveBeenCalledTimes(1);
  expect(instance.postMessage).toHaveBeenCalledWith({
    expression: "diff(x^2,x)",
  });
  instance.onmessage?.({ data: { answer: "2*x" } } as MessageEvent);
  expect(await answer).toBe("2*x");
  expect(instance.terminate).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60000);
  expect(instance.terminate).not.toHaveBeenCalled();
  releaseMathWorker();
  expect(instance.terminate).toHaveBeenCalledTimes(1);
});

it.each(["12÷3=", "12/3=", "12∕3=", String.raw`12\div3=`])(
  "evaluates handwritten division locally as %s",
  async (input) => {
    const { instance } = worker();
    const result = calculateAsync(input);
    instance.onmessage?.({
      data: { answer: calculateLocal(input, true) },
    } as MessageEvent);
    await expect(result).resolves.toBe("4");
  },
);

it.each([
  [String.raw`50\%+2`, "2.5"],
  [String.raw`100+10\%`, "100.1"],
])(
  "keeps the LaTeX percentage in %s distinct from modulo",
  async (formula, expected) => {
    const { instance } = worker();
    const { calculateLatex } = await import("./latexCalculation");
    const result = recognizeMath(
      `${formula}=`,
      "calculation",
      new AbortController().signal,
    );
    expect(instance.postMessage).toHaveBeenCalledWith({ latex: formula });
    instance.onmessage?.({
      data: { answer: calculateLatex(formula) },
    } as MessageEvent);
    await expect(result).resolves.toMatchObject({ answer: expected });
  },
);

it("terminates a stalled solver and rejects instead of freezing or writing an answer", async () => {
  vi.useFakeTimers();
  const { instance } = worker();
  const result = calculateAsync("limit(sin(x)/x,x,0)");
  const rejected = expect(result).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(7000);
  expect(instance.terminate).not.toHaveBeenCalled();
  instance.onmessage?.({ data: { started: true } } as MessageEvent);
  await vi.advanceTimersByTimeAsync(6000);
  await rejected;
  expect(instance.terminate).toHaveBeenCalledTimes(1);
});

it("terminates immediately on source cancellation and ignores a late response", async () => {
  const { instance } = worker();
  const controller = new AbortController();
  const result = calculateAsync("integrate(x,x)", controller.signal);
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await rejected;
  expect(instance.terminate).toHaveBeenCalledTimes(1);
  instance.onmessage?.({ data: { answer: "late answer" } } as MessageEvent);
});

it("does not fall back to synchronous symbolic execution when workers are unavailable", async () => {
  vi.stubGlobal("Worker", undefined);
  await expect(calculateAsync("diff(x^2,x)")).rejects.toThrow();
});

it("sends unflattened LaTeX and nontrivial scientific work to the worker", async () => {
  const { instance, create } = worker();
  const result = calculateAsync(String.raw`\sin(30^\circ)=`);
  expect(instance.postMessage).toHaveBeenCalledWith({
    latex: String.raw`\sin(30^\circ)`,
  });
  instance.onmessage?.({ data: { answer: "1/2" } } as MessageEvent);
  expect(await result).toBe("1/2");
  const next = calculateAsync("sin30°");
  expect(create).toHaveBeenCalledTimes(1);
  expect(instance.postMessage.mock.calls[1][0]).toHaveProperty("expression");
  instance.onmessage?.({ data: { answer: "1/2" } } as MessageEvent);
  expect(await next).toBe("1/2");
});

it("preserves the structural division token in a fraction expression", async () => {
  const { instance } = worker();
  const result = calculateAsync(String.raw`\frac{12}{2}÷3`);
  expect(instance.postMessage).toHaveBeenCalledWith({
    latex: String.raw`\frac{12}{2}\div 3`,
  });
  instance.onmessage?.({ data: { answer: "2" } } as MessageEvent);
  await expect(result).resolves.toBe("2");
});

it("cleans up a failed worker submission immediately", async () => {
  vi.useFakeTimers();
  const { instance } = worker();
  instance.postMessage.mockImplementation(() => {
    throw new Error("Worker unavailable");
  });
  await expect(calculateAsync(String.raw`\sqrt{2}`)).rejects.toThrow(
    "Worker unavailable",
  );
  expect(instance.terminate).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("finishes another symbolic expression while the first stalls, then cancels only the removed first source", async () => {
  vi.useFakeTimers();
  const instances: ReturnType<typeof worker>["instance"][] = [];
  vi.stubGlobal(
    "Worker",
    vi.fn(() => {
      const instance = {
        onmessage: undefined,
        onerror: undefined,
        postMessage: vi.fn(),
        terminate: vi.fn(),
      };
      instances.push(instance);
      return instance;
    }),
  );
  const source = new AbortController();
  const first = calculateAsync("integrate(sin(x),x)", source.signal);
  const rejected = expect(first).rejects.toMatchObject({ name: "AbortError" });
  const second = calculateAsync("diff(x^2,x)");
  expect(instances).toHaveLength(2);
  instances[1].onmessage?.({ data: { answer: "2*x" } } as MessageEvent);
  await expect(second).resolves.toBe("2*x");
  expect(instances[0].terminate).not.toHaveBeenCalled();
  source.abort();
  await rejected;
  expect(instances[0].terminate).toHaveBeenCalledTimes(1);
  expect(instances[1].terminate).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["y=x", "y＝-x", "y=x^2+3", "y=x-9"])(
  "matches the plot engine for %s without waiting for a worker",
  async (input) => {
    const { create } = worker();
    const { functionInkPlot } = await import("./mathPlotNotation");
    await expect(
      recognizeMath(input, "function", new AbortController().signal),
    ).resolves.toEqual({ kind: "function", plot: functionInkPlot(input) });
    expect(create).not.toHaveBeenCalled();
  },
);

it("checks the visible domain in the worker for a shifted graph outside the viewport", async () => {
  const { instance } = worker();
  const result = recognizeMath(
    "y=x-100",
    "function",
    new AbortController().signal,
  );
  expect(instance.postMessage).toHaveBeenCalledWith({
    functionLatex: "y=x-100",
  });
  instance.onmessage?.({
    data: { error: "No real-valued plot in this range" },
  } as MessageEvent);
  await expect(result).rejects.toThrow("No real-valued plot in this range");
});

it("starts the function worker on selection and uses it for the first handwritten expression", async () => {
  const { instance, create } = worker();
  prepareMathWorker("function");
  prepareMathWorker("function");
  const result = recognizeMath(
    "y=cos(x)",
    "function",
    new AbortController().signal,
  );
  expect(create).toHaveBeenCalledTimes(1);
  expect(instance.postMessage.mock.calls).toEqual([
    [{ prepare: "function" }],
    [{ functionLatex: "y=cos(x)" }],
  ]);
  instance.onmessage?.({
    data: { plot: { expression: "cos(x)" } },
  } as MessageEvent);
  await expect(result).resolves.toMatchObject({
    plot: { expression: "cos(x)" },
  });
});

it("keeps the engine warm when an OCR candidate is rejected before plotting y=cos(x)", async () => {
  const { instance, create } = worker();
  const signal = new AbortController().signal;
  const rejected = recognizeMath("yz==x", "function", signal);
  instance.onmessage?.({
    data: { error: "Invalid function expression" },
  } as MessageEvent);
  await expect(rejected).rejects.toThrow("Invalid function expression");
  const result = recognizeMath("y=cos(x)", "function", signal);
  expect(create).toHaveBeenCalledTimes(1);
  instance.onmessage?.({
    data: { plot: { expression: "cos(x)" } },
  } as MessageEvent);
  await expect(result).resolves.toMatchObject({
    plot: { expression: "cos(x)" },
  });
});

it("does not create a standby worker while an expression is being solved", async () => {
  const { instance, create } = worker();
  const result = calculateAsync("2+2-(1+20)=");
  prepareMathWorker("function");
  prepareMathWorker("calculation");
  expect(create).toHaveBeenCalledTimes(1);
  expect(instance.postMessage).toHaveBeenCalledTimes(1);
  instance.onmessage?.({ data: { answer: "-17" } } as MessageEvent);
  await expect(result).resolves.toBe("-17");
  prepareMathWorker("function");
  expect(instance.postMessage).toHaveBeenLastCalledWith({
    prepare: "function",
  });
  expect(create).toHaveBeenCalledTimes(1);
});

it("reuses the prepared math worker across pen changes", async () => {
  const { instance, create } = worker();
  prepareMathWorker("function");
  prepareMathWorker("calculation");
  expect(create).toHaveBeenCalledTimes(1);
  expect(instance.postMessage.mock.calls).toEqual([
    [{ prepare: "function" }],
    [{ prepare: "calculation" }],
  ]);
  const result = recognizeMath(
    "y=cos(x)",
    "function",
    new AbortController().signal,
  );
  expect(instance.postMessage).toHaveBeenLastCalledWith({
    functionLatex: "y=cos(x)",
  });
  instance.onmessage?.({
    data: { plot: { expression: "cos(x)" } },
  } as MessageEvent);
  await expect(result).resolves.toMatchObject({
    plot: { expression: "cos(x)" },
  });
  expect(instance.terminate).not.toHaveBeenCalled();
});

it.each([
  ["y=x^(2)", "x^(2)"],
  ["y=Sinx", "sin(x)"],
  ["y=lnx", "log(x)"],
])(
  "plots the common handwritten form %s without a worker round trip",
  async (text, expression) => {
    const { create } = worker();
    await expect(
      recognizeMath(text, "function", new AbortController().signal),
    ).resolves.toMatchObject({
      plot: { expression },
    });
    expect(create).not.toHaveBeenCalled();
  },
);

it("finishes active calculations during memory pressure before releasing them", async () => {
  const { instance } = worker();
  const result = calculateAsync("sqrt(4)");
  releaseMathWorker();
  expect(instance.terminate).not.toHaveBeenCalled();
  instance.onmessage?.({ data: { answer: "2" } } as MessageEvent);
  await expect(result).resolves.toBe("2");
  expect(instance.terminate).toHaveBeenCalledTimes(1);
});

it("only reuses sampled branches within their own validated request", async () => {
  const { instance } = worker();
  const signal = new AbortController().signal;
  const plot = { ...defaultPlot, expression: "1/x+x^2" };
  const result = recognizeMath("y=1/x+x^2", "function", signal);
  const geometry = {
    curves: [
      {
        expression: plot.expression,
        lines: [
          [
            [1, 2],
            [2, 4.5],
          ],
        ],
      },
    ],
    intersections: [],
  };
  instance.onmessage?.({ data: { plot, geometry } } as MessageEvent);
  await expect(result).resolves.toEqual({ kind: "function", plot });
  expect(standardGeometry(standardInkPlot({ ...plot, signal })!)).toBe(
    geometry,
  );
  expect(standardInkPlot({ ...plot, signal, range: 5 })).toBeUndefined();
  expect(
    standardInkPlot({ ...plot, expression: "tan(x)", signal }),
  ).toBeUndefined();
  expect(
    standardInkPlot({
      ...plot,
      signal: new AbortController().signal,
      geometry,
    }),
  ).toBeUndefined();
});
