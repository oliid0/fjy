import * as reader from "./documentReader";
import * as pages from "./pagePdf";
import { quizPdf } from "./quizPdf";

import type { QuizRecord } from "./quizHistory";

const record = (id: string): QuizRecord => ({
  id,
  title: `${id}题组`,
  prompt: "",
  status: "completed",
  createdAt: 1700000000000,
  updatedAt: 1700000000000,
  error: "",
  quiz: {
    title: id,
    questions: [
      {
        type: "single",
        question: `${id}题干`,
        options: ["选项甲", "选项乙"],
        answer: ["A"],
        steps: ["计算步骤"],
        explanation: "中文解析",
      },
    ],
    sources: [],
  },
});
let drawn: string[];
let canvases: HTMLCanvasElement[];
beforeEach(() => {
  drawn = [];
  canvases = [];
  vi.spyOn(reader, "documentCanvasBlob").mockImplementation(
    async (canvas, mime) => {
      expect(mime).toBe("image/jpeg");
      canvases.push(canvas);
      const context = canvas.getContext("2d")!;
      drawn.push(
        vi
          .mocked(context.fillText)
          .mock.calls.map(([text]) => String(text))
          .join(""),
      );
      for (const [, , y] of vi.mocked(context.fillText).mock.calls) {
        expect(y).toBeLessThan(1754 - 72);
      }
      return new Blob(["jpeg page"], { type: "image/jpeg" });
    },
  );
  vi.spyOn(pages, "rasterPagesPdf").mockImplementation(
    async () => new Blob(["pdf"], { type: "application/pdf" }),
  );
});
afterEach(() => vi.restoreAllMocks());

it("combines selected quizzes into one A4 PDF while keeping Chinese questions, choices, answers and explanation", async () => {
  const result = await quizPdf(
    [record("第一份"), record("第二份")],
    new AbortController().signal,
  );
  expect(result.type).toBe("application/pdf");
  expect(pages.rasterPagesPdf).toHaveBeenCalledTimes(1);
  expect(canvases).toHaveLength(2);
  const text = drawn.join("");
  for (const expected of [
    "第一份题组",
    "第二份题组",
    "第一份题干",
    "选项甲",
    "选项乙",
    "计算步骤",
    "中文解析",
    "A",
  ]) {
    expect(text).toContain(expected);
  }
  expect(
    canvases.every((canvas) => canvas.width === 1240 && canvas.height === 1754),
  ).toBe(true);
});

it("flows long questions onto further pages instead of clipping them or shrinking the whole document", async () => {
  const value = record("长题");
  value.quiz!.questions[0].question = "完整的一行内容\n".repeat(160);
  await quizPdf([value], new AbortController().signal);
  expect(canvases.length).toBeGreaterThan(3);
  expect(drawn.join("").match(/完整的一行内容/g)).toHaveLength(160);
  expect(drawn.join("")).toContain("中文解析");
});

it("rejects unfinished selections and missing required figures without returning an empty PDF", async () => {
  await expect(
    quizPdf(
      [{ ...record("pending"), status: "generating" }],
      new AbortController().signal,
    ),
  ).rejects.toThrow();
  const value = record("图示");
  value.quiz!.questions[0].image = {
    method: "draw",
    status: "error",
    error: "图示尚未生成",
    caption: "图",
    spec: { mode: "vega-lite", spec: { mark: "point" } },
  };
  await expect(quizPdf([value], new AbortController().signal)).rejects.toThrow(
    "图示尚未生成",
  );
  expect(pages.rasterPagesPdf).not.toHaveBeenCalled();
});

it("stops a cancelled export before generating or saving its pages", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    quizPdf([record("cancelled")], controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(pages.rasterPagesPdf).not.toHaveBeenCalled();
});

it("draws the existing MathJax formulas and scientific PNG into the exported pages", async () => {
  const original = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    "decode",
  );
  Object.defineProperty(HTMLImageElement.prototype, "decode", {
    configurable: true,
    async value(this: HTMLImageElement) {
      Object.defineProperties(this, {
        naturalWidth: { configurable: true, value: 600 },
        naturalHeight: { configurable: true, value: 400 },
      });
    },
  });
  try {
    const value = record("公式与图示");
    value.quiz!.questions[0].question = "计算 $x^2$";
    value.quiz!.questions[0].answer = ["$\\frac{1}{2}$"];
    value.quiz!.questions[0].image = {
      method: "draw",
      status: "ready",
      caption: "图示",
      dataURL:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
      spec: { mode: "vega-lite", spec: { mark: "point" } },
    };
    await quizPdf([value], new AbortController().signal);
    const images = canvases.flatMap(
      (canvas) => vi.mocked(canvas.getContext("2d")!.drawImage).mock.calls,
    );
    expect(images.length).toBeGreaterThanOrEqual(3);
    expect(
      images.some(
        ([image]) =>
          image instanceof HTMLImageElement &&
          image.src.startsWith("data:image/svg+xml"),
      ),
    ).toBe(true);
    expect(
      images.some(
        ([image]) =>
          image instanceof HTMLImageElement &&
          image.src.startsWith("data:image/png"),
      ),
    ).toBe(true);
  } finally {
    if (original) {
      Object.defineProperty(HTMLImageElement.prototype, "decode", original);
    } else {
      Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
    }
  }
});
