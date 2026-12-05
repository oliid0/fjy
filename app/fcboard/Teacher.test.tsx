import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
  cleanup,
} from "@testing-library/react";
import { t } from "@fcboard/fcboard/i18n";
import { getDefaultAppState } from "@fcboard/fcboard/appState";
import { Capacitor } from "@capacitor/core";

import type { FcboardImperativeAPI, DataURL } from "@fcboard/fcboard/types";

import { Teacher } from "./Teacher";
import { render } from "./test/render";
import { classroomCommands } from "./commands";
import * as ai from "./ai";
import * as quizzes from "./quiz";
import * as quizRequests from "./quizRequests";
import * as files from "./boardFile";
import * as pdf from "./quizPdf";

import type { QuizRecord } from "./quizHistory";

const persistence = vi.hoisted(() => ({
  records: new Map<string, unknown>(),
  load: vi.fn(),
  save: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("./quizHistory", async (original) => ({
  ...(await original<typeof import("./quizHistory")>()),
  loadQuizRecords: persistence.load,
  saveQuizRecord: persistence.save,
  deleteQuizRecords: persistence.remove,
}));
vi.mock("./quizPdf", () => ({
  quizPdf: vi.fn(async () => new Blob(["pdf"], { type: "application/pdf" })),
}));

beforeEach(() => {
  vi.spyOn(quizRequests, "verifyQuizAnswer").mockImplementation(
    async (question) => question,
  );
  persistence.records.clear();
  persistence.load
    .mockReset()
    .mockImplementation(async () => [...persistence.records.values()]);
  persistence.save
    .mockReset()
    .mockImplementation(async (record: QuizRecord) => {
      persistence.records.set(record.id, structuredClone(record));
    });
  persistence.remove.mockReset().mockImplementation(async (ids: string[]) => {
    ids.forEach((id) => persistence.records.delete(id));
  });
  vi.clearAllMocks();
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.restoreAllMocks();
});

const setup = () => {
  const api = {
    id: "teacher-owner",
    getAppState: () => ({ ...getDefaultAppState(), width: 1600, height: 900 }),
    getSceneElements: () => [],
    getFiles: () => ({}),
    updateScene: vi.fn(),
  } as unknown as FcboardImperativeAPI;
  vi.spyOn(ai, "boardContext").mockResolvedValue({
    elements: [],
    text: "question",
    image: undefined,
  });
  const chat = vi.spyOn(ai, "chat");
  const view = render(<Teacher api={api} />);
  return { api, chat, view };
};
const quiz = (title = "Builder quiz"): quizzes.Quiz => ({
  title,
  questions: [
    {
      id: "q1",
      type: "calculation",
      question: "2+3=?",
      answer: ["5"],
      explanation: "Add two and three.",
    },
  ],
  sources: [],
});
const openLibrary = async () => {
  await act(async () => {
    await classroomCommands.execute({ name: "quiz.library" });
  });
  await screen.findByRole("button", { name: t("fcboard.quizLibrary.new") });
};
const openBuilder = async () => {
  await act(async () => {
    await classroomCommands.execute({ name: "assistant.open" });
  });
  await screen.findByRole("textbox", {
    name: t("fcboard.quizForm.supplement"),
  });
};
const closeResult = () =>
  fireEvent.click(
    within(
      screen.getByRole("dialog", { name: t("fcboard.quizForm.results") }),
    ).getByRole("button", { name: t("buttons.close") }),
  );
const select = (title: string) =>
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: t("fcboard.quizLibrary.select", { title }),
    }),
  );
const row = (title: string) =>
  screen
    .getByRole("checkbox", { name: t("fcboard.quizLibrary.select", { title }) })
    .closest("tr")!;
const launch = (prompt: string, args: Record<string, unknown> = {}) => {
  let pending!: Promise<unknown>;
  act(() => {
    pending = classroomCommands.execute({
      name: "quiz.generate",
      args: { prompt, ...args },
    });
  });
  return pending.catch((failure) => failure);
};
const deferred = () => {
  const pending: {
    prompt: string;
    signal: AbortSignal;
    progress: NonNullable<Parameters<typeof quizzes.generateQuiz>[5]>;
    finish: (quiz: quizzes.Quiz) => void;
  }[] = [];
  const generate = vi.spyOn(quizzes, "generateQuiz").mockImplementation(
    (prompt, signal, _text, _image, _type, progress) =>
      new Promise((resolve) => {
        pending.push({ prompt, signal, progress: progress!, finish: resolve });
      }),
  );
  return { pending, generate };
};

it("opens the persistent task list from the history command, with real empty and bulk disabled states", async () => {
  const { api } = setup();
  await openLibrary();
  expect(
    screen.getByRole("columnheader", {
      name: t("fcboard.quizLibrary.question"),
    }),
  ).toBeVisible();
  expect(
    screen.getByRole("columnheader", { name: t("fcboard.quizLibrary.time") }),
  ).toBeVisible();
  expect(
    screen.getByRole("columnheader", { name: t("fcboard.quizLibrary.status") }),
  ).toBeVisible();
  expect(await screen.findByText(t("fcboard.quizLibrary.empty"))).toBeVisible();
  expect(
    screen.getByRole("button", { name: t("fcboard.quizLibrary.export") }),
  ).toBeDisabled();
  expect(
    screen.getByRole("button", { name: t("fcboard.quizLibrary.cancel") }),
  ).toBeDisabled();
  expect(ai.boardContext).not.toHaveBeenCalled();
  expect(api.updateScene).not.toHaveBeenCalled();
});

it("submits the optional settings and opens the result directly", async () => {
  const { api } = setup();
  const generate = vi.spyOn(quizzes, "generateQuiz").mockResolvedValue(quiz());
  await openBuilder();
  fireEvent.change(
    screen.getByRole("combobox", { name: t("fcboard.quizForm.grade") }),
    { target: { value: "5" } },
  );
  fireEvent.change(
    screen.getByRole("combobox", { name: t("fcboard.quizForm.type") }),
    { target: { value: "calculation" } },
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: t("fcboard.quizLibrary.subject") }),
    { target: { value: "数学" } },
  );
  fireEvent.change(
    screen.getByRole("combobox", { name: t("fcboard.quizForm.difficulty") }),
    { target: { value: "easy" } },
  );
  fireEvent.change(
    screen.getByRole("textbox", { name: t("fcboard.quizForm.supplement") }),
    { target: { value: "分数加减法" } },
  );
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.quizForm.generate") }),
  );
  expect(await screen.findByTitle(/分数加减法/)).toBeVisible();
  expect(generate).toHaveBeenCalledWith(
    expect.stringContaining("Grade 5"),
    expect.any(AbortSignal),
    "question",
    undefined,
    "calculation",
    expect.any(Function),
    undefined,
  );
  expect(generate.mock.calls[0][0]).toContain("Difficulty: easy");
  expect(generate.mock.calls[0][0]).toContain("Subject: 数学");
  expect(generate.mock.calls[0][0]).toContain("分数加减法");
  expect(api.updateScene).not.toHaveBeenCalled();
});

it("allows a new quiz with all optional controls unset", async () => {
  setup();
  const generate = vi.spyOn(quizzes, "generateQuiz").mockResolvedValue(quiz());
  await openBuilder();
  expect(
    screen.getByRole("combobox", { name: t("fcboard.quizForm.difficulty") }),
  ).toHaveValue("any");
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.quizForm.generate") }),
  );
  await screen.findByRole("dialog", { name: t("fcboard.quizForm.results") });
  expect(generate.mock.calls[0][0]).not.toMatch(
    /Grade:|Difficulty:|Subject:|only single/,
  );
  expect(generate.mock.calls[0][4]).toBeUndefined();
});

it("uses an imported document for selection and clears it when reopening the composer", async () => {
  const { chat } = setup();
  chat.mockResolvedValue(
    JSON.stringify({
      questions: [{ ...quiz().questions[0], excerpt: "2+3=?" }],
    }),
  );
  await openBuilder();
  const composer = screen.getByRole("dialog", {
    name: t("fcboard.quizForm.title"),
  });
  const header = composer.querySelector("header")!;
  expect(
    within(header)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    t("fcboard.quizLibrary.history"),
    t("fcboard.fullscreen"),
    t("buttons.close"),
  ]);
  const file = new File([], "题库.txt");
  file.arrayBuffer = async () =>
    new TextEncoder().encode("题库\n1. 2+3=?\n答案：5").buffer as ArrayBuffer;
  fireEvent.change(composer.querySelector('input[type="file"]')!, {
    target: { files: [file] },
  });
  await screen.findByText(file.name);
  fireEvent.change(
    within(composer).getByRole("textbox", {
      name: t("fcboard.quizForm.supplement"),
    }),
    {
      target: { value: "出1道题" },
    },
  );
  fireEvent.click(
    within(composer).getByRole("button", {
      name: t("fcboard.quizForm.generate"),
    }),
  );
  await screen.findByRole("dialog", { name: t("fcboard.quizForm.results") });
  await waitFor(() =>
    expect([...persistence.records.values()][0]).toMatchObject({
      status: "completed",
    }),
  );
  expect(ai.boardContext).not.toHaveBeenCalled();
  expect(chat).toHaveBeenCalledTimes(1);
  expect(chat.mock.calls[0][3]?.chatSearch).toBeUndefined();
  expect(JSON.stringify(chat.mock.calls[0][0])).toContain("答案：5");
  expect(JSON.stringify([...persistence.records.values()])).not.toContain(
    "答案：5",
  );
  closeResult();
  await openBuilder();
  expect(screen.queryByText(file.name)).toBeNull();
});

it("keeps simultaneous out-of-order jobs separate and shows Open only after each completes", async () => {
  setup();
  const { pending } = deferred();
  const first = launch("力学");
  const second = launch("数学");
  await waitFor(() => expect(pending).toHaveLength(2));
  await openLibrary();
  expect(within(row("力学")).queryByRole("button")).toBeNull();
  expect(within(row("数学")).queryByRole("button")).toBeNull();
  await act(async () => {
    pending[1].finish(quiz("数学"));
    await second;
  });
  expect(pending[0].signal.aborted).toBe(false);
  expect(
    within(row("数学")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  ).toBeVisible();
  await act(async () => {
    pending[0].finish(quiz("力学"));
    await first;
  });
  expect(
    await classroomCommands.execute({ name: "quiz.inspect" }),
  ).toMatchObject({ title: "数学", count: 1 });
  fireEvent.click(
    within(row("力学")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  );
  expect(await screen.findByTitle("力学")).toBeVisible();
  expect(
    await classroomCommands.execute({ name: "quiz.inspect" }),
  ).toMatchObject({ title: "力学" });
});

it("closes and reopens the list without cancelling requests or generating again", async () => {
  const { view } = setup();
  const { pending, generate } = deferred();
  const job = launch("持续出题");
  await waitFor(() => expect(pending).toHaveLength(1));
  closeResult();
  fireEvent.click(screen.getByRole("button", { name: t("buttons.close") }));
  expect(pending[0].signal.aborted).toBe(false);
  await act(async () => {
    pending[0].finish(quiz("持续出题"));
    await job;
  });
  await openLibrary();
  fireEvent.click(
    within(row("持续出题")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  );
  const frame = await screen.findByTitle("持续出题");
  fireEvent.click(screen.getByRole("button", { name: t("buttons.close") }));
  fireEvent.click(
    within(row("持续出题")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  );
  expect(view.getByTitle("持续出题")).toBe(frame);
  expect(generate).toHaveBeenCalledTimes(1);
});

it("cancels selected running jobs but retains their records and ignores uncooperative late completions", async () => {
  setup();
  const { pending } = deferred();
  const first = launch("取消这份");
  const second = launch("继续这份");
  await waitFor(() => expect(pending).toHaveLength(2));
  await openLibrary();
  select("取消这份");
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.quizLibrary.cancel") }),
  );
  expect(pending[0].signal.aborted).toBe(true);
  expect(pending[1].signal.aborted).toBe(false);
  expect(
    within(row("取消这份")).getByText(t("fcboard.quizLibrary.cancelled")),
  ).toBeVisible();
  expect(within(row("取消这份")).queryByRole("button")).toBeNull();
  await act(async () => {
    pending[0].finish(quiz("晚到结果"));
    await first;
    pending[1].finish(quiz("继续这份"));
    await second;
  });
  expect(screen.queryByText("晚到结果")).toBeNull();
  await waitFor(() =>
    expect(
      [...persistence.records.values()].some(
        (record) => (record as QuizRecord).status === "cancelled",
      ),
    ).toBe(true),
  );
});

it("deletes selected running jobs by cancelling and removing them, without late resurrection", async () => {
  setup();
  const { pending } = deferred();
  const job = launch("删除这份");
  await waitFor(() => expect(pending).toHaveLength(1));
  await openLibrary();
  select("删除这份");
  fireEvent.click(screen.getByRole("button", { name: t("labels.delete") }));
  expect(pending[0].signal.aborted).toBe(true);
  expect(screen.queryByText("删除这份")).toBeNull();
  await act(async () => {
    pending[0].finish(quiz("晚到结果"));
    await job;
  });
  await waitFor(() => expect(persistence.remove).toHaveBeenCalledTimes(1));
  expect(persistence.records.size).toBe(0);
  expect(screen.queryByText("晚到结果")).toBeNull();
});

it("merges only selected completed records into one real PDF save and supports deleting completed records", async () => {
  setup();
  const generate = vi
    .spyOn(quizzes, "generateQuiz")
    .mockImplementation(async (prompt) => quiz(prompt));
  const save = vi
    .spyOn(files, "saveDocumentPdf")
    .mockImplementation(async (content) => {
      expect((await content).type).toBe("application/pdf");
      return true;
    });
  await act(async () => {
    await launch("第一份");
    await launch("第二份");
  });
  await openLibrary();
  select("第一份");
  select("第二份");
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.quizLibrary.export") }),
  );
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(pdf.quizPdf).toHaveBeenCalledWith(
    expect.arrayContaining([
      expect.objectContaining({ title: "第一份" }),
      expect.objectContaining({ title: "第二份" }),
    ]),
    expect.any(AbortSignal),
  );
  expect(generate).toHaveBeenCalledTimes(2);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: t("labels.delete") }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: t("labels.delete") }));
  await waitFor(() => expect(persistence.records.size).toBe(0));
  expect(screen.queryByText("第一份")).toBeNull();
});

it("restores saved completed and cancelled records after remount, with timestamps and without model calls", async () => {
  const { view } = setup();
  const { pending, generate } = deferred();
  const completed = launch("已完成记录");
  const cancelled = launch("取消记录");
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => {
    pending[0].finish(quiz("已完成记录"));
    await completed;
  });
  await openLibrary();
  select("取消记录");
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.quizLibrary.cancel") }),
  );
  await act(async () => {
    pending[1].finish(quiz("忽略"));
    await cancelled;
  });
  await waitFor(() =>
    expect(
      [...persistence.records.values()]
        .map((record) => (record as QuizRecord).status)
        .sort(),
    ).toEqual(["cancelled", "completed"]),
  );
  view.unmount();
  const restored = setup();
  await openLibrary();
  expect(
    within(row("取消记录")).getByText(t("fcboard.quizLibrary.cancelled")),
  ).toBeVisible();
  expect(row("已完成记录").querySelector("time")?.dateTime).toMatch(/^20/);
  fireEvent.click(
    within(row("已完成记录")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  );
  expect(await restored.view.findByTitle("已完成记录")).toBeVisible();
  expect(generate).toHaveBeenCalledTimes(2);
});

it("shows real generation and storage errors while preserving input and usable records", async () => {
  setup();
  vi.spyOn(quizzes, "generateQuiz").mockRejectedValue(
    new Error("provider busy"),
  );
  await openBuilder();
  fireEvent.change(
    screen.getByRole("textbox", { name: t("fcboard.quizForm.supplement") }),
    { target: { value: "Retry these requirements" } },
  );
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.quizForm.generate") }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("provider busy");
  closeResult();
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.quizLibrary.new") }),
  );
  expect(
    await screen.findByRole("textbox", {
      name: t("fcboard.quizForm.supplement"),
    }),
  ).toHaveValue("Retry these requirements");
  const composer = screen.getByRole("dialog", {
    name: t("fcboard.quizForm.title"),
  });
  fireEvent.click(
    within(composer).getByRole("button", { name: t("buttons.close") }),
  );
  persistence.save.mockRejectedValue(new Error("storage full"));
  vi.mocked(quizzes.generateQuiz).mockResolvedValue(quiz("仍可打开"));
  await act(async () => {
    await launch("仍可打开");
  });
  await openLibrary();
  expect(await screen.findByText("storage full")).toBeVisible();
  expect(
    within(row("仍可打开")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  ).toBeEnabled();
});

it("keeps captured generation through page changes, but cancels a snapshot still reading the outgoing page", async () => {
  setup();
  const { pending } = deferred();
  const job = launch("已截图任务");
  await waitFor(() => expect(pending).toHaveLength(1));
  act(() => classroomCommands.invalidate());
  expect(pending[0].signal.aborted).toBe(false);
  await act(async () => {
    pending[0].finish(quiz("已截图任务"));
    await job;
  });
  await openLibrary();
  expect(
    within(row("已截图任务")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  ).toBeVisible();
  let finish!: (context: Awaited<ReturnType<typeof ai.boardContext>>) => void;
  vi.mocked(ai.boardContext).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const capturing = launch("未完成截图");
  act(() => classroomCommands.invalidate());
  await act(async () => {
    finish({ elements: [], text: "late", image: undefined });
    await capturing;
  });
  await openLibrary();
  expect(
    within(row("未完成截图")).getByText(t("fcboard.quizLibrary.cancelled")),
  ).toBeVisible();
  expect(pending).toHaveLength(1);
});

it("uses the exact supplied screenshot without OCR or recapturing and allows the agent to inspect/reopen it", async () => {
  const { chat } = setup();
  chat.mockImplementation(async (_messages, _signal, _settings, options) => {
    options?.chatSearch?.([
      { title: "Addition", url: "https://example.com/addition" },
    ]);
    return JSON.stringify({
      type: "single",
      question: "1+1？",
      options: ["1", "2"],
      answer: ["B"],
    });
  });
  let receipt: unknown;
  await act(async () => {
    receipt = await launch("出1道题", {
      context: { image: "data:image/png;base64,selection" },
    });
  });
  expect(receipt).toEqual({ title: "1+1？", count: 1 });
  expect(ai.boardContext).not.toHaveBeenCalled();
  expect(chat).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(chat.mock.calls[0][0])).toContain(
    "data:image/png;base64,selection",
  );
  expect(
    await classroomCommands.execute({
      name: "quiz.inspect",
      args: { index: 0 },
    }),
  ).toMatchObject({ answer: ["B"] });
  await act(async () => {
    await classroomCommands.execute({ name: "quiz.open" });
  });
  const frame = await screen.findByTitle("1+1？");
  await act(async () => {
    await classroomCommands.execute({ name: "quiz.open" });
  });
  expect(screen.getByTitle("1+1？")).toBe(frame);
  await expect(
    classroomCommands.execute({ name: "quiz.inspect", args: { index: 1 } }),
  ).rejects.toThrow();
});

it("opens progressive results and keeps pending history rows from reopening", async () => {
  setup();
  const { pending } = deferred();
  const job = launch("有进度");
  await waitFor(() => expect(pending).toHaveLength(1));
  act(() =>
    pending[0].progress({
      ...quiz("有进度"),
      plannedCount: 2,
      generating: true,
    }),
  );
  expect(
    screen.getByRole("dialog", { name: t("fcboard.quizForm.results") }),
  ).toBeVisible();
  await openLibrary();
  expect(within(row("有进度")).getByText("1 / 2")).toBeVisible();
  expect(within(row("有进度")).queryByRole("button")).toBeNull();
  expect(
    await classroomCommands.execute({
      name: "quiz.inspect",
      args: { index: 0 },
    }),
  ).toMatchObject({ question: "2+3=?" });
  await act(async () => {
    pending[0].finish(quiz("有进度"));
    await job;
  });
  expect(
    within(row("有进度")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  ).toBeVisible();
});

it("retries a completed scientific diagram locally and saves its own record without replacing the iframe", async () => {
  setup();
  const value = quiz("图示题");
  value.questions[0].image = {
    method: "draw",
    status: "error",
    error: "drawing failed",
    caption: "Force",
    spec: {
      mode: "vega-lite",
      spec: {
        data: { values: [{ x: 1, y: 2 }] },
        mark: "point",
        encoding: {
          x: { field: "x", type: "quantitative" },
          y: { field: "y", type: "quantitative" },
        },
      },
    },
  };
  vi.spyOn(quizzes, "generateQuiz").mockResolvedValue(value);
  const retry = vi
    .spyOn(quizRequests, "generateQuizImage")
    .mockResolvedValue("data:image/png;base64,aGVsbG8=" as DataURL);
  await act(async () => {
    await launch("图示题");
  });
  const frame = (await screen.findByTitle("图示题")) as HTMLIFrameElement;
  const post = vi.spyOn(frame.contentWindow!, "postMessage");
  fireEvent.load(frame);
  const channel = post.mock.calls.at(-1)![0].channel;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { type: "quiz-retry-image", channel, id: "q1" },
      }),
    );
  });
  expect(retry).toHaveBeenCalledTimes(1);
  expect(
    await classroomCommands.execute({
      name: "quiz.inspect",
      args: { index: 0 },
    }),
  ).toMatchObject({
    image: { status: "ready", dataURL: "data:image/png;base64,aGVsbG8=" },
  });
  expect(screen.getByTitle("图示题")).toBe(frame);
});

it("hides its panels before native PixelCopy and opens results after capture", async () => {
  setup();
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  const generate = vi.spyOn(quizzes, "generateQuiz").mockResolvedValue(quiz());
  vi.mocked(ai.boardContext).mockImplementationOnce(async () => {
    expect(
      screen.queryByRole("dialog", { name: t("fcboard.quizForm.title") }),
    ).toBeNull();
    return {
      elements: [],
      text: "actual board",
      image: "data:image/png;base64,board" as DataURL,
    };
  });
  await openBuilder();
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.quizForm.generate") }),
  );
  await screen.findByRole("dialog", { name: t("fcboard.quizForm.results") });
  expect(generate.mock.calls[0][3]).toBe("data:image/png;base64,board");
});

it("does not register the removed lesson player, floating return entry, or task-switch selector", async () => {
  const { view } = setup();
  for (const name of [
    "lesson.ask",
    "lesson.teach",
    "lesson.resume",
    "lesson.audio",
    "lesson.reopen",
  ]) {
    expect(classroomCommands.has(name)).toBe(false);
  }
  expect(classroomCommands.read("teacher")).toBeUndefined();
  expect(view.container.querySelector(".fc-quiz-return")).toBeNull();
  await openLibrary();
  expect(
    screen.queryByRole("combobox", { name: t("fcboard.quizForm.results") }),
  ).toBeNull();
});

it("cancels only a caller-aborted source and retains its cancelled record", async () => {
  setup();
  const { pending } = deferred();
  const caller = new AbortController();
  const first = launch("源已擦除", { signal: caller.signal });
  const second = launch("其他区域");
  await waitFor(() => expect(pending).toHaveLength(2));
  act(() => caller.abort());
  expect(pending[0].signal.aborted).toBe(true);
  expect(pending[1].signal.aborted).toBe(false);
  await openLibrary();
  expect(
    within(row("源已擦除")).getByText(t("fcboard.quizLibrary.cancelled")),
  ).toBeVisible();
  await act(async () => {
    pending[0].finish(quiz("不应出现"));
    await first;
    pending[1].finish(quiz("其他区域"));
    await second;
  });
  expect(screen.queryByText("不应出现")).toBeNull();
});

it("retains completed questions and reports the actual partial count and failed items", async () => {
  setup();
  vi.spyOn(quizzes, "generateQuiz").mockResolvedValue({
    ...quiz("部分完成"),
    plannedCount: 2,
    errors: ["第二题失败"],
  });
  await act(async () => {
    await launch("部分完成");
  });
  await openLibrary();
  expect(within(row("部分完成")).getByText("1 / 2")).toBeVisible();
  expect(within(row("部分完成")).getByText("第二题失败")).toBeVisible();
  expect(
    within(row("部分完成")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  ).toBeEnabled();
});

it("restores cancelled and completed rows when durable deletion fails", async () => {
  setup();
  const { pending } = deferred();
  const completed = launch("不能丢的成题");
  const running = launch("不能丢的记录");
  await waitFor(() => expect(pending).toHaveLength(2));
  await act(async () => {
    pending[0].finish(quiz("不能丢的成题"));
    await completed;
  });
  persistence.remove.mockRejectedValue(new Error("delete failed"));
  await openLibrary();
  select("不能丢的成题");
  select("不能丢的记录");
  fireEvent.click(screen.getByRole("button", { name: t("labels.delete") }));
  expect(pending[1].signal.aborted).toBe(true);
  expect(await screen.findByRole("alert")).toHaveTextContent("delete failed");
  expect(
    within(row("不能丢的成题")).getByRole("button", {
      name: t("fcboard.quizLibrary.open"),
    }),
  ).toBeEnabled();
  expect(
    within(row("不能丢的记录")).getByText(t("fcboard.quizLibrary.cancelled")),
  ).toBeVisible();
  await act(async () => {
    pending[1].finish(quiz("忽略晚回"));
    await running;
  });
});

it("retains a named screenshot task when cancelled before its first question arrives", async () => {
  setup();
  const { pending } = deferred();
  const job = launch("截图要求", {
    context: { image: "data:image/png;base64,selection" },
  });
  await waitFor(() => expect(pending).toHaveLength(1));
  act(() =>
    pending[0].progress({
      title: "截图要求",
      questions: [],
      sources: [],
      plannedCount: 2,
      generating: true,
    }),
  );
  await openLibrary();
  select(t("fcboard.quizLibrary.selection"));
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.quizLibrary.cancel") }),
  );
  await waitFor(() =>
    expect([...persistence.records.values()]).toEqual([
      expect.objectContaining({
        title: t("fcboard.quizLibrary.selection"),
        status: "cancelled",
      }),
    ]),
  );
  await act(async () => {
    pending[0].finish(quiz("晚回"));
    await job;
  });
});
