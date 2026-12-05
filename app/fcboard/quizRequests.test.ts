import { generateQuizImage, verifyQuizAnswer } from "./quizRequests";
import * as ai from "./ai";
import { AIRequestTimeoutError } from "./aiTransport";
import * as images from "./imageGeneration";
import * as graphics from "./quizGraphic";
import { quizFigureResource, validateQuizFigure } from "./quizFigure";
import { defaults } from "./settings";

import type { QuizQuestion } from "./quiz";

const question = (): QuizQuestion => ({
  type: "calculation",
  question: "三角形AB=3，BC=4，AC=?",
  answer: ["5"],
  image: {
    method: "draw",
    status: "pending",
    caption: "三角形ABC",
    spec: {
      mode: "jsxgraph",
      boundingbox: [-1, 5, 5, -1],
      elements: [
        { id: "A", type: "point", parents: [0, 0] },
        { id: "B", type: "point", parents: [3, 0] },
        { id: "C", type: "point", parents: [3, 4] },
        { id: "triangle", type: "polygon", parents: ["A", "B", "C"] },
      ],
    },
  },
});
afterEach(() => vi.restoreAllMocks());

it("blindly checks and confirms the corrected interval answer in two separate calls", async () => {
  const exercise: QuizQuestion = {
    type: "single",
    question:
      "f is symmetric about x=3 and strictly increasing for x≥3. If f(m−1)<f(2), find m.",
    options: ["m<3", "m>3", "3<m<5", "m<3 or m>5"],
    answer: ["A"],
  };
  const proof = "f(2)=f(4). Therefore |m−4|<1, or 3<m<5.";
  const chat = vi
    .spyOn(ai, "chat")
    .mockResolvedValue(JSON.stringify({ answer: ["C"], explanation: proof }));
  await expect(
    verifyQuizAnswer(
      exercise,
      undefined,
      new AbortController().signal,
      defaults,
    ),
  ).resolves.toMatchObject({ answer: ["C"], explanation: proof });
  expect(chat).toHaveBeenCalledTimes(2);
  expect(
    chat.mock.calls.map(([, , , options]) => options?.reasoningEffort),
  ).toEqual(["low", "medium"]);
  for (const [messages, , , options] of chat.mock.calls) {
    expect(JSON.parse(String(messages[1].content))).toEqual({
      type: exercise.type,
      question: exercise.question,
      options: exercise.options,
    });
    expect(options?.chatSearch).toBeUndefined();
  }
});

it("rejects a question with no unique answer", async () => {
  vi.spyOn(ai, "chat").mockResolvedValue('{"answer":[],"explanation":""}');
  await expect(
    verifyQuizAnswer(
      { ...question(), type: "single", options: ["5", "5.0"], answer: ["A"] },
      undefined,
      new AbortController().signal,
      defaults,
    ),
  ).rejects.toThrow();
});

it("retries a timed-out solver without changing the exercise", async () => {
  const chat = vi
    .spyOn(ai, "chat")
    .mockRejectedValueOnce(new AIRequestTimeoutError())
    .mockResolvedValueOnce(
      '{"answer":["A"],"explanation":"The only correct choice is A."}',
    );
  const exercise = {
    ...question(),
    type: "single" as const,
    options: ["5", "6"],
    answer: ["A"],
  };
  await expect(
    verifyQuizAnswer(
      exercise,
      undefined,
      new AbortController().signal,
      defaults,
    ),
  ).resolves.toMatchObject({ answer: ["A"] });
  expect(chat).toHaveBeenCalledTimes(2);
  expect(chat.mock.calls[0][0]).toEqual(chat.mock.calls[1][0]);
});

it("renders same-response diagram JSON locally without a model or generated image request", async () => {
  const chat = vi.spyOn(ai, "chat");
  const image = vi.spyOn(images, "generateImage");
  const render = vi
    .spyOn(graphics, "renderQuizGraphic")
    .mockResolvedValue("data:image/png;base64,YWJj");
  const value = question();
  expect(await generateQuizImage(value, new AbortController().signal)).toBe(
    "data:image/png;base64,YWJj",
  );
  expect(render.mock.calls[0][0]).toMatchObject({ libraries: ["jsxgraph"] });
  expect(render.mock.calls[0][0].html).toContain('"parents":["A","B","C"]');
  expect(chat).not.toHaveBeenCalled();
  expect(image).not.toHaveBeenCalled();
});
it("reports local rendering errors immediately and retries only local rendering", async () => {
  const render = vi
    .spyOn(graphics, "renderQuizGraphic")
    .mockRejectedValueOnce(new Error("invalid geometry"))
    .mockResolvedValueOnce("data:image/png;base64,YWJj");
  const value = question();
  await expect(
    generateQuizImage(value, new AbortController().signal),
  ).rejects.toThrow("invalid geometry");
  await expect(
    generateQuizImage(value, new AbortController().signal),
  ).resolves.toContain("data:image/png");
  expect(render).toHaveBeenCalledTimes(2);
});
it("rejects an invalid geometry spec before rendering and escapes text as JSON", async () => {
  const value = question().image!.spec;
  expect(() => validateQuizFigure({ ...value, mode: "generate" })).toThrow();
  expect(() =>
    validateQuizFigure({ ...value, boundingbox: [0, 0, 0, 0] }),
  ).toThrow();
  expect(
    (
      await quizFigureResource(
        {
          ...value,
          elements: [
            {
              id: "label",
              type: "text",
              parents: [0, 0, "</script><script>alert(1)</script>"],
            },
          ],
        },
        "safe",
      )
    ).html,
  ).not.toContain("</script><script>");
});
it("cancels before opening any graphic frame", async () => {
  const render = vi.spyOn(graphics, "renderQuizGraphic");
  const controller = new AbortController();
  controller.abort();
  await expect(
    generateQuizImage(question(), controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(render).not.toHaveBeenCalled();
});
