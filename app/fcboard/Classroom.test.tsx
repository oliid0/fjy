import { t } from "@fcboard/fcboard/i18n";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { convertToFcboardElements, exportToBlob } from "@fcboard/fcboard";
import { pointFrom } from "@fcboard/math";
import { getCommonBounds } from "@fcboard/element";
import { FONT_FAMILY } from "@fcboard/common";
import { Capacitor } from "@capacitor/core";

import { API } from "@fcboard/fcboard/tests/helpers/api";

import type { FcboardElement } from "@fcboard/element/types";

import type { DataURL, FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { installResponsesModelFixture } from "./test/responsesModel";

import { render as renderWithProvider } from "./test/render";
import { interactiveResource } from "./test/interactiveResource";
import { defaultPlot } from "./math";

import { Classroom } from "./Classroom";
import { SelectionActions } from "./SelectionActions";
import * as ai from "./ai";
import * as transport from "./aiTransport";
import * as duplexSpeech from "./duplexSpeech";
import * as images from "./imageGeneration";
import * as ocr from "./ocr";
import * as digitalInk from "./digitalInk";
import * as speech from "./speech";
import * as recordingExport from "./recordingExport";
import * as localSpeech from "./localSpeech";
import * as cloudSpeech from "./cloudSpeech";
import { classroomCommands } from "./commands";
import { NativeRecording } from "./nativeRecording";
import { BoardRecorder, loadRecordings, saveRecordings } from "./recording";
import {
  currentSettings,
  defaults as applicationDefaults,
  saveSettings,
} from "./settings";
import { handwritingText } from "./handwriting";
import { insertionDefaults, renderInsertion } from "./insertObjects";
import { documentSourceSignature } from "./documents";
import { validateInkInput } from "./inkWriting";

import { readWidgets } from "./widgets";
import {
  generatedResources,
  deleteGeneratedResource,
} from "./generatedResources";
import { comparisonVisualization } from "./test/comparisonVisualization";

import type { InkStroke } from "./documents";

const nativeVoice = vi.hoisted(() => ({
  systemVoiceAction: vi.fn(),
  modelDefaults: vi.fn(),
  voiceCaptureOwner: vi.fn(),
  voiceWakeStatus: vi.fn(),
  addListener: vi.fn(),
}));

vi.mock("./native", async (importOriginal) => {
  const native = await importOriginal<typeof import("./native")>();
  return {
    ...native,
    Classroom: new Proxy(native.Classroom, {
      get(target, key, receiver) {
        if (typeof key === "string" && Object.hasOwn(nativeVoice, key)) {
          return nativeVoice[key as keyof typeof nativeVoice];
        }
        return Reflect.get(target, key, receiver);
      },
    }),
  };
});

vi.mock("@fcboard/fcboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@fcboard/fcboard")>()),
  exportToBlob: vi.fn(async () => new Blob(["jpeg"], { type: "image/jpeg" })),
  ToolbarExtras: ({
    children,
    toolId,
  }: {
    children: React.ReactNode;
    toolId?: string;
  }) => (toolId ? null : <>{children}</>),
}));
vi.mock("./pagePdf", () => ({
  rasterPagesPdf: vi.fn(
    async () => new Blob(["%PDF-1.4"], { type: "application/pdf" }),
  ),
}));
vi.mock("./BoardSwitcher", () => ({ BoardSwitcher: () => null }));
vi.mock("./quizHistory", () => ({
  loadQuizRecords: vi.fn(async () => []),
  saveQuizRecord: vi.fn(async () => {}),
  deleteQuizRecords: vi.fn(async () => {}),
}));

// These fixtures mock Chat JSON; native/Ark Responses contracts have dedicated suites.
const defaults = {
  ...applicationDefaults,
  endpoint: "https://example.com/v1/responses",
};

const render = (component: React.ReactElement) =>
  renderWithProvider(
    <div className="fcboard" data-fcboard-id="classroom-test">
      {component}
    </div>,
  );

const askSelection = () => {
  fireEvent.click(screen.getByRole("button", { name: "AI" }));
  fireEvent.click(
    screen.getByRole("menuitem", { name: t("fcboard.selection_question") }),
  );
};

const generatedQuiz = {
  title: "Generated quiz",
  questions: [
    {
      type: "short",
      question: "State the main idea.",
      answer: ["The current idea"],
      explanation: "Use the visible notes.",
    },
  ],
  sources: [{ title: "Education", url: "https://www.moe.gov.cn/" }],
};

const quizReply = (...args: Parameters<typeof ai.chat>) => {
  args[3]?.chatSearch?.(generatedQuiz.sources);
  const source = args[0][1].content;
  const text =
    typeof source === "string"
      ? source
      : source.find((part) => part.type === "text")!.text;
  const task = JSON.parse(text).task;
  return JSON.stringify({
    ...generatedQuiz.questions[0],
    question: `State the main idea for topic ${task}.`,
    needsImage: false,
  });
};

const columnStrokes = (prefix: string, offset = 0): InkStroke[] =>
  [
    [
      [100 + offset, 100],
      [180 + offset, 140],
    ],
    [
      [110 + offset, 170],
      [180 + offset, 210],
    ],
    [
      [80 + offset, 225],
      [200 + offset, 225],
    ],
  ].map((points, index) => ({
    id: `${prefix}-${index}`,
    points: points as [number, number][],
    color: "#101010",
    width: 2,
  }));
const columnElements = (prefix: string, offset = 0) =>
  columnStrokes(prefix, offset).map((stroke) =>
    API.createElement({
      type: "freedraw",
      id: stroke.id,
      x: stroke.points[0][0],
      y: stroke.points[0][1],
      points: stroke.points.map(([x, y]) =>
        pointFrom<import("@fcboard/math").LocalPoint>(
          x - stroke.points[0][0],
          y - stroke.points[0][1],
        ),
      ),
      strokeColor: stroke.color,
    }),
  );

describe("selection-driven classroom controls", () => {
  let scene: readonly FcboardElement[];
  let api: FcboardImperativeAPI;
  let selected: Record<string, boolean>;
  let change: Set<() => void>;
  let mutate: Set<
    Parameters<NonNullable<FcboardImperativeAPI["onSceneMutation"]>>[0]
  >;
  let cursorButton: "up" | "down";
  const selectText = (text: string) => {
    scene = convertToFcboardElements([{ type: "text", x: 100, y: 100, text }]);
    selected = { [scene[0].id]: true };
  };
  beforeEach(() => installResponsesModelFixture());

  beforeEach(() => {
    nativeVoice.modelDefaults.mockResolvedValue({
      local: true,
      constrained: false,
    });
    nativeVoice.voiceWakeStatus.mockResolvedValue({ enabled: false });
    nativeVoice.voiceCaptureOwner.mockResolvedValue(undefined);
    nativeVoice.addListener.mockResolvedValue({
      remove: vi.fn().mockResolvedValue(undefined),
    });
    vi.spyOn(localSpeech, "prepareLocalSpeech").mockResolvedValue(undefined);
    vi.spyOn(localSpeech, "releaseIdleLocalSpeech").mockResolvedValue(
      undefined,
    );
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:recording");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    scene = [];
    selected = {};
    change = new Set();
    mutate = new Set();
    cursorButton = "up";
    localStorage.clear();
    sessionStorage.clear();
    saveSettings(
      {
        ...defaults,
        model: "mock-visual-model",
        apiKey: "mock-key",
        answerStyle: "text",
      },
      false,
    );
    api = {
      id: "classroom-test",
      getSceneElements: () =>
        scene.some((element) => element.isDeleted)
          ? scene.filter((element) => !element.isDeleted)
          : scene,
      getSceneElementsIncludingDeleted: () => scene,
      getSceneElementsMapIncludingDeleted: () =>
        new Map(scene.map((element) => [element.id, element])),
      getAppState: () => ({
        scrollX: 0,
        scrollY: 0,
        width: 1600,
        height: 900,
        offsetLeft: 0,
        offsetTop: 0,
        zoom: { value: 1 },
        selectedElementIds: selected,
        activeTool: { type: "selection" },
        cursorButton,
      }),
      getFiles: () => ({}),
      addFiles: vi.fn(),
      setActiveTool: vi.fn(),
      onPointerDown: () => () => {},
      onCanvasPress: () => () => {},
      onPointerUp: () => () => {},
      updateScene: vi.fn(
        (update: Parameters<FcboardImperativeAPI["updateScene"]>[0]) => {
          if (update.elements) {
            const next = new Set(update.elements.map(({ id }) => id));
            const removed = scene
              .filter(({ id }) => !next.has(id))
              .map(({ id }) => id);
            scene = update.elements;
            mutate.forEach((listener) => listener(scene, removed));
          }
          if (update.appState?.selectedElementIds) {
            selected = update.appState.selectedElementIds;
          }
          change.forEach((listener) => listener());
        },
      ),
      onChange: (listener: Parameters<FcboardImperativeAPI["onChange"]>[0]) => {
        const notify = () => listener(scene, api.getAppState(), {});
        change.add(notify);
        return () => change.delete(notify);
      },
      onSceneMutation: (
        listener: Parameters<
          NonNullable<FcboardImperativeAPI["onSceneMutation"]>
        >[0],
      ) => {
        mutate.add(listener);
        listener(scene, []);
        return () => mutate.delete(listener);
      },
    } as unknown as FcboardImperativeAPI;
  });
  afterEach(() => vi.restoreAllMocks());

  it("reopens the unified file picker while the previous file is still loading", async () => {
    const view = render(<Classroom api={api} />);
    const finish: (() => void)[] = [];
    const pick = vi.fn(
      () => new Promise<void>((resolve) => finish.push(resolve)),
    );
    const release = classroomCommands.register("files.pick", "@internal", pick);
    const pending: Promise<unknown>[] = [];
    try {
      for (let index = 0; index < 2; index++) {
        act(() => {
          pending.push(
            classroomCommands.execute({
              name: "ui.invoke",
              args: { command: "files.pick" },
            }),
          );
        });
      }
      expect(pick).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => {
        finish.forEach((resolve) => resolve());
        await Promise.all(pending);
      });
      release();
      view.unmount();
    }
  });

  it.each([false, true])(
    "submits a quiz builder request with current context and preserves the board (whole=%s)",
    async (whole) => {
      selectText("selected note");
      const original = scene;
      const read = vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: scene,
        text: "Current notes",
        image: undefined,
      });
      const chat = vi
        .spyOn(ai, "chat")
        .mockImplementation(async (...args) => quizReply(...args));
      const recognize = vi.spyOn(ocr, "recognizeHandwriting");
      render(<Classroom api={api} />);
      await act(async () => {
        await classroomCommands.execute({
          name: "assistant.open",
          args: { whole },
        });
      });
      expect(
        await screen.findByRole("dialog", {
          name: t("fcboard.quizForm.title"),
        }),
      ).toBeVisible();
      expect(read).not.toHaveBeenCalled();
      expect(recognize).not.toHaveBeenCalled();
      fireEvent.change(
        screen.getByRole("textbox", { name: t("fcboard.quizForm.supplement") }),
        { target: { value: "出1道分数题" } },
      );
      await act(async () => {
        await classroomCommands.execute({ name: "panel.close" });
      });
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: t("fcboard.quizForm.title") }),
        ).toBeNull(),
      );
      await act(async () => {
        await classroomCommands.execute({
          name: "assistant.open",
          args: { whole },
        });
      });
      expect(
        screen.getByRole("textbox", { name: t("fcboard.quizForm.supplement") }),
      ).toHaveValue("出1道分数题");
      read.mockResolvedValue({
        elements: scene,
        text: "Notes changed before submission",
        image: undefined,
      });
      fireEvent.click(
        screen.getByRole("button", { name: t("fcboard.quizForm.generate") }),
      );
      await waitFor(() =>
        expect(
          screen.getByTitle(
            String(
              (classroomCommands.read("quiz") as { title?: string })?.title ||
                "",
            ),
          ),
        ).toBeVisible(),
      );
      expect(
        screen.getByTitle(
          String(
            (classroomCommands.read("quiz") as { title?: string })?.title || "",
          ),
        ),
      ).toHaveAttribute("sandbox", "allow-scripts");
      expect(JSON.stringify(chat.mock.calls[0][0])).toContain(
        "Notes changed before submission",
      );
      expect(scene).toBe(original);
      expect(recognize).not.toHaveBeenCalled();
      expect(classroomCommands.has("question.cancel")).toBe(false);
    },
  );

  it("exposes one question command without the legacy capture and AI panel aliases", async () => {
    render(<Classroom api={api} />);
    expect(classroomCommands.has("assistant.open")).toBe(true);
    expect(classroomCommands.has("canvas.capture")).toBe(false);
    await expect(
      classroomCommands.execute({ name: "panel.open", args: { panel: "ai" } }),
    ).rejects.toThrow();
    expect(
      screen.queryByRole("dialog", { name: t("fcboard.quizForm.title") }),
    ).toBeNull();
  });

  it("prompts for a key before reading the board for a summary", async () => {
    saveSettings({ ...defaults, apiKey: "" }, false);
    const chat = vi.spyOn(ai, "chat");
    render(<Classroom api={api} />);
    const message = t("fcboard.enter_the_key_in_the_api_key_field");
    await act(async () => {
      await expect(
        classroomCommands.execute({ name: "canvas.summary" }),
      ).rejects.toThrow(message);
    });
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(chat).not.toHaveBeenCalled();
  });

  it("summarizes the entire current board in a draggable dialog and toggles summary full screen without writing the scene", async () => {
    selectText("selected topic");
    const chat = vi.spyOn(ai, "chat").mockResolvedValue("完整白板总结");
    render(<Classroom api={api} />);
    await act(async () => {
      await classroomCommands.execute({ name: "canvas.summary" });
    });
    expect(chat.mock.calls[0][3]?.pdf?.filename).toBe("whiteboard-1-1.pdf");
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: t("fcboard.ai_summary") }),
      ).getByRole("button", { name: t("buttons.close") }),
    );
    await act(async () => {
      await classroomCommands.execute({ name: "canvas.summary" });
    });
    expect(chat).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.refreshSummary") }),
    );
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
    expect(
      screen.getByRole("dialog", { name: t("fcboard.ai_summary") }),
    ).toBeVisible();
    expect(api.updateScene).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", {
        name: t("fcboard.fullscreen"),
      }),
    );
    expect(
      screen
        .getByRole("button", {
          name: t("fcboard.media_exit_fullscreen"),
        })
        .closest("[role=dialog]"),
    ).toHaveTextContent("完整白板总结");
    fireEvent.click(
      screen.getByRole("button", {
        name: t("fcboard.media_exit_fullscreen"),
      }),
    );
    expect(
      screen.queryByRole("button", {
        name: t("fcboard.media_exit_fullscreen"),
      }),
    ).toBeNull();
    expect(
      screen.getByRole("button", {
        name: t("fcboard.fullscreen"),
      }),
    ).toBeVisible();
  });

  it("streams lesson summary text in place and lets settings replace the fullscreen window", async () => {
    selectText("subject notes");
    let onDelta!: (chunk: string) => void;
    let complete!: (text: string) => void;
    const chat = vi
      .spyOn(ai, "chat")
      .mockImplementation((_messages, _signal, _settings, options) => {
        onDelta = options!.onDelta!;
        return new Promise((resolve) => {
          complete = resolve;
        });
      });
    render(<Classroom api={api} />);
    let running!: Promise<unknown>;
    act(() => {
      running = classroomCommands.execute({ name: "canvas.summary" });
    });
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    act(() => onDelta("Lesson notes\n\nFirst sentence"));
    const summary = screen.getByRole("dialog", { name: "Lesson notes" });
    expect(summary).toHaveTextContent("First sentence");
    expect(
      within(summary).getByRole("button", { name: t("fcboard.size") }),
    ).toBeEnabled();
    fireEvent.click(
      within(summary).getByRole("button", { name: t("fcboard.fullscreen") }),
    );
    expect(summary).toHaveAttribute("data-fullscreen", "true");
    await act(async () => {
      await classroomCommands.execute({ name: "board.settings" });
    });
    expect(screen.queryByRole("dialog", { name: "Lesson notes" })).toBeNull();
    expect(
      screen.getByRole("dialog", { name: t("fcboard.whiteboard_settings") }),
    ).toBeVisible();
    await act(async () => {
      complete("Lesson notes\n\nFirst sentence and the end.");
      await running;
    });
    expect(
      screen.getByRole("dialog", { name: t("fcboard.whiteboard_settings") }),
    ).toBeVisible();
  });

  it("summarizes prior lesson boards and the current PDF together without navigation or scene changes", async () => {
    selectText("current lesson board conclusion");
    const previous = convertToFcboardElements([
      { type: "text", x: 100, y: 100, text: "prior lesson law derivation" },
    ]);
    const chat = vi.spyOn(ai, "chat").mockResolvedValue("完整混合课堂总结");
    const navigate = vi.fn();
    const releases = [
      classroomCommands.context("document", () => ({
        id: "mixed-pdf",
        name: "lesson.pdf",
        page: 2,
        text: "original PDF source",
        ink: [],
        selection: [],
        viewport: { left: 0, top: 0, scroll: 0 },
      })),
      classroomCommands.register("document.snapshot", "@internal", () => ({
        name: "lesson.pdf",
        page: 2,
        text: "current PDF equation and original source",
        image: "data:image/png;base64,pdf-page",
      })),
      classroomCommands.register("document.page", "page", navigate),
      classroomCommands.register("board.switch", "switch", navigate),
      classroomCommands.register("board.pages", "@internal", () => ({
        active: "current",
        boards: [
          {
            id: "prior",
            name: "白板一",
            elements: previous,
            files: {},
            view: {},
            updated: 1,
          },
          {
            id: "current",
            name: "白板二",
            elements: scene,
            files: {},
            view: {},
            updated: 2,
          },
        ],
      })),
    ];
    const view = render(<Classroom api={api} />);
    releases.push(
      classroomCommands.context("classroom.scope", () => ({
        boards: ["prior", "current"],
      })),
    );
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "canvas.summary" });
      });
      expect(chat.mock.calls[0][3]?.pdf?.filename).toBe("whiteboard-1-2.pdf");
      expect(
        vi
          .mocked(exportToBlob)
          .mock.calls.slice(-2)
          .map(([input]) => input.elements),
      ).toEqual([previous, scene]);
      const input = JSON.stringify(chat.mock.calls[0][0]);
      for (const text of [
        "白板一",
        "白板二",
        "current PDF equation and original source",
        "lesson.pdf",
        "data:image/png;base64,pdf-page",
      ]) {
        expect(input).toContain(text);
      }
      expect(navigate).not.toHaveBeenCalled();
      expect(api.updateScene).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      releases.forEach((release) => release());
    }
  });

  it("keeps captured quiz generation through page changes and reopens completed results from the task list", async () => {
    vi.spyOn(ai, "boardContext").mockResolvedValue({
      elements: [],
      text: "question",
      image: undefined,
    });
    const finishes: ((value: string) => void)[] = [];
    const chat = vi
      .spyOn(ai, "chat")
      .mockImplementation((_messages, _signal, _settings, options) => {
        options?.chatSearch?.(generatedQuiz.sources);
        return new Promise((resolve) => {
          finishes.push(resolve);
        });
      });
    render(<Classroom api={api} />);
    await act(async () => {
      await classroomCommands.execute({ name: "assistant.open" });
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: t("fcboard.quizForm.generate"),
      }),
    );
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(3));
    act(() => classroomCommands.invalidate());
    expect(chat.mock.calls.every((call) => !call[1]?.aborted)).toBe(true);
    await act(async () => {
      for (let index = 0; index < 5; index++) {
        await waitFor(() => expect(finishes[index]).toBeDefined());
        finishes[index](
          JSON.stringify({
            ...generatedQuiz.questions[0],
            question: `实际题目${index}`,
            needsImage: false,
          }),
        );
      }
    });
    await waitFor(() =>
      expect(classroomCommands.read("quiz")).toMatchObject({
        count: 5,
        generating: false,
      }),
    );
    await act(async () => {
      await classroomCommands.execute({ name: "quiz.open" });
    });
    expect(
      screen.getByRole("dialog", { name: t("fcboard.quizForm.results") }),
    ).toBeVisible();
    expect(scene.some((element) => element.customData?.fcWrittenText)).toBe(
      false,
    );
  });

  it.each([
    ["cube", "front", 11],
    ["cylinder", "side", 3],
  ] as const)(
    "colors, unfolds, copies and deletes the complete %s through one selection row",
    async (kind, face, nets) => {
      api.setActiveTool = vi.fn();
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        x: 300,
        y: 350,
        left: 300,
        top: 350,
        right: 344,
        bottom: 392,
        width: 44,
        height: 42,
        toJSON: () => ({}),
      });
      render(<Classroom api={api} />);
      await act(async () => {
        await classroomCommands.execute({
          name: "tools.insert",
          args: { kind },
        });
      });
      const original = readWidgets(api)[0].id;
      const row = () =>
        within(
          screen.getByRole("toolbar", { name: t("fcboard.selection_actions") }),
        );
      expect(
        screen.queryByRole("slider", { name: t("fcboard.rotation") }),
      ).toBeNull();
      fireEvent.click(
        row().getByRole("button", { name: t("fcboard.face_colors") }),
      );
      fireEvent.click(screen.getByRole("button", { name: "#ef4444" }));
      await waitFor(() =>
        expect(readWidgets(api)[0].params.solid.colors[face]).toBe("#ef4444"),
      );
      fireEvent.keyDown(
        screen.getByRole("dialog", { name: t("fcboard.face_colors") }),
        { key: "Escape" },
      );
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: t("fcboard.face_colors") }),
        ).toBeNull(),
      );
      fireEvent.click(
        row().getByRole("button", { name: t("fcboard.unfold_shape") }),
      );
      await waitFor(() =>
        expect(readWidgets(api)[0].params.solid.unfold).toBe(1),
      );
      fireEvent.click(
        row().getByRole("button", { name: t("fcboard.unfolding_nets") }),
      );
      fireEvent.click(
        screen.getByRole("button", {
          name: t("fcboard.net_index", { index: nets }),
        }),
      );
      await waitFor(() =>
        expect(readWidgets(api)[0].params.solid.net).toBe(nets - 1),
      );
      expect(readWidgets(api)[0].params.solid.colors[face]).toBe("#ef4444");
      expect(screen.queryByRole("button", { name: "AI" })).toBeNull();
      fireEvent.click(row().getByRole("button", { name: t("labels.copy") }));
      await waitFor(() => expect(readWidgets(api)).toHaveLength(2));
      const clone = readWidgets(api).find((widget) => widget.id !== original)!;
      expect(clone.params.solid.colors[face]).toBe("#ef4444");
      fireEvent.click(row().getByRole("button", { name: t("labels.delete") }));
      await waitFor(() =>
        expect(readWidgets(api).map((widget) => widget.id)).toEqual([original]),
      );
      expect(
        api
          .getSceneElements()
          .some((element) => element.customData?.fcWidget?.id === clone.id),
      ).toBe(false);
      expect(
        scene.filter(
          (element) => element.customData?.fcWidget?.id === clone.id,
        ),
      ).not.toHaveLength(0);
      expect(
        scene
          .filter((element) => element.customData?.fcWidget?.id === clone.id)
          .every((element) => element.isDeleted),
      ).toBe(true);
    },
  );

  it.each(["sphere", "cone", "frustum", "prism", "pyramid"] as const)(
    "keeps %s as one factory-colored object with independent shape color and common object actions",
    async (kind) => {
      api.setActiveTool = vi.fn();
      const state = api.getAppState;
      vi.spyOn(api, "getAppState").mockImplementation(() => ({
        ...state(),
        currentItemStrokeColor: "#dc2626",
        whiteboardShapeStyle: { color: "#17243c", fill: false },
      }));
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        left: 100,
        top: 100,
        right: 140,
        bottom: 140,
        width: 40,
        height: 40,
        x: 100,
        y: 100,
        toJSON: () => ({}),
      });
      render(<Classroom api={api} />);
      await act(async () => {
        await classroomCommands.execute({
          name: "tools.insert",
          args: { kind },
        });
      });
      expect(scene.length).toBeGreaterThan(1);
      expect(scene.every((element) => element.strokeColor === "#17243c")).toBe(
        true,
      );
      expect(new Set(scene.map((element) => element.groupIds[0])).size).toBe(1);
      const row = within(
        screen.getByRole("toolbar", { name: t("fcboard.selection_actions") }),
      );
      expect(
        row.queryByRole("button", { name: t("fcboard.unfold_shape") }),
      ).toBeNull();
      fireEvent.click(
        row.getByRole("button", { name: t("fcboard.selection_color") }),
      );
      fireEvent.click(
        within(
          screen.getByRole("dialog", { name: t("fcboard.selection_color") }),
        ).getByRole("button", { name: "#ff0000" }),
      );
      await waitFor(() =>
        expect(
          scene.every((element) => element.strokeColor === "#ff0000"),
        ).toBe(true),
      );
      expect(api.getAppState().currentItemStrokeColor).toBe("#dc2626");
      expect(readWidgets(api)[0].params.solid?.stroke).toBe("#ff0000");
      expect(
        screen.queryByRole("button", { name: t("fcboard.close_tool_panel") }),
      ).toBeNull();
    },
  );

  it.each(["local", "system"] as const)(
    "starts and pauses %s voice from the toolbox while a document operation still owns the UI lock",
    async (provider) => {
      if (provider === "local") {
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
      }
      saveSettings(
        {
          ...defaults,
          speechKey: "",
          speech: provider,
        },
        false,
      );
      const cancel = vi.fn().mockResolvedValue(undefined);
      const stop = vi.fn();
      const capture = vi
        .spyOn(localSpeech, "startLocalSpeech")
        .mockResolvedValue({
          stop: vi.fn().mockResolvedValue(undefined),
          cancel,
        });
      const system = vi
        .spyOn(speech, "startSystemSpeech")
        .mockResolvedValue(stop);
      const view = render(<Classroom api={api} />);
      let finish!: () => void;
      const opening = vi.fn(
        () => new Promise<void>((resolve) => (finish = resolve)),
      );
      const ordinary = vi.fn();
      const release = classroomCommands.register(
        "test.opening",
        "@internal",
        opening,
      );
      const releaseOrdinary = classroomCommands.register(
        "test.ordinary",
        "@internal",
        ordinary,
      );
      let pending!: Promise<unknown>;
      try {
        act(() => {
          pending = classroomCommands.execute({
            name: "ui.invoke",
            args: { command: "test.opening", origin: "tools" },
          });
        });
        expect(opening).toHaveBeenCalledTimes(1);
        await act(async () => {
          await classroomCommands.execute({
            name: "ui.invoke",
            args: { command: "voice.toggle", origin: "tools" },
          });
        });
        expect(provider === "system" ? system : capture).toHaveBeenCalledTimes(
          1,
        );
        expect(classroomCommands.read("classroom")).toMatchObject({
          listening: true,
        });
        await act(async () => {
          await classroomCommands.execute({
            name: "ui.invoke",
            args: { command: "test.ordinary", origin: "tools" },
          });
          await classroomCommands.execute({
            name: "ui.invoke",
            args: { command: "voice.toggle", origin: "tools" },
          });
        });
        expect(ordinary).not.toHaveBeenCalled();
        expect(provider === "system" ? stop : cancel).toHaveBeenCalledTimes(1);
        expect(classroomCommands.read("classroom")).toMatchObject({
          listening: false,
        });
        await act(async () => {
          finish();
          await pending;
          await classroomCommands.execute({
            name: "ui.invoke",
            args: { command: "test.ordinary", origin: "tools" },
          });
        });
        expect(ordinary).toHaveBeenCalledTimes(1);
      } finally {
        finish?.();
        await pending;
        release();
        releaseOrdinary();
        view.unmount();
      }
    },
  );

  it.each(["local", "system"] as const)(
    "keeps %s voice listening across consecutive turns until explicitly stopped",
    async (provider) => {
      if (provider === "local") {
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
      }
      saveSettings(
        {
          ...defaults,
          speechKey: "",
          speech: provider,
        },
        false,
      );
      let deliver!: (text: string) => void;
      const stop = vi.fn();
      const cancel = vi.fn().mockResolvedValue(undefined);
      const local = vi
        .spyOn(localSpeech, "startLocalSpeech")
        .mockImplementation(async (onLine) => {
          deliver = (text) => onLine({ time: 0, text });
          return { stop: vi.fn().mockResolvedValue(undefined), cancel };
        });
      const system = vi
        .spyOn(speech, "startSystemSpeech")
        .mockImplementation(async (onText) => {
          deliver = onText;
          return stop;
        });
      const cloud = vi.spyOn(ai, "chat");
      const view = render(<Classroom api={api} />);
      const clear = vi.fn();
      const release = classroomCommands.register(
        "canvas.clear",
        "Clear the actual board",
        clear,
      );
      vi.useFakeTimers();
      try {
        await act(async () => {
          await classroomCommands.execute({ name: "voice.toggle" });
        });
        act(() => deliver("清空"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(200);
        });
        act(() => deliver("白板"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(449);
        });
        expect(clear).not.toHaveBeenCalled();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
        expect(clear).toHaveBeenCalledTimes(1);
        expect(stop).not.toHaveBeenCalled();
        expect(cancel).not.toHaveBeenCalled();
        act(() => deliver("清空白板"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(clear).toHaveBeenCalledTimes(2);
        act(() => deliver("写一个1+1=2"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(450);
        });
        expect(handwritingText(scene)).toContain("1+1=2");
        expect(
          document.body.querySelector(":scope > .fc-voice-caption"),
        ).toHaveTextContent(t("fcboard.assistant_completed"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2500);
        });
        expect(
          document.body.querySelector(":scope > .fc-voice-caption"),
        ).toHaveTextContent(t("fcboard.assistant_completed"));
        expect(view.container.querySelector(".fc-voice-orb")).not.toBeNull();
        expect(scene.every((element) => element.type === "freedraw")).toBe(
          true,
        );
        await act(async () => {
          await classroomCommands.execute({ name: "voice.toggle" });
        });
        act(() => deliver("清空白板"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(clear).toHaveBeenCalledTimes(2);
        expect(cloud).not.toHaveBeenCalled();
        if (provider !== "system") {
          expect(local).toHaveBeenCalledTimes(1);
          expect(cancel).toHaveBeenCalledTimes(1);
          expect(system).not.toHaveBeenCalled();
        } else {
          expect(system).toHaveBeenCalledWith(
            expect.any(Function),
            expect.any(Function),
            true,
          );
          expect(stop).toHaveBeenCalledTimes(1);
          expect(local).not.toHaveBeenCalled();
        }
      } finally {
        view.unmount();
        release();
        vi.useRealTimers();
      }
    },
  );

  it.each([
    { apiKey: "", online: true },
    { apiKey: "configured", online: false },
  ])(
    "uses direct Android commands when the agent is unavailable ($online, $apiKey)",
    async ({ apiKey, online }) => {
      vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(online);
      saveSettings({ ...defaults, speech: "local", apiKey }, false);
      vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
      nativeVoice.voiceCaptureOwner.mockResolvedValue(undefined);
      nativeVoice.voiceWakeStatus.mockResolvedValue({ enabled: false });
      nativeVoice.addListener.mockResolvedValue({
        remove: () => Promise.resolve(),
      });
      const system = nativeVoice.systemVoiceAction
        .mockReset()
        .mockImplementation(async ({ text }) => ({
          status: text === "写一个标题" ? "unhandled" : "opened",
        }));
      let deliver!: (text: string) => void;
      vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
        async (onLine) => {
          deliver = (text) => onLine({ time: 0, text });
          return {
            stop: vi.fn(),
            cancel: vi.fn().mockResolvedValue(undefined),
          };
        },
      );
      const post = vi.spyOn(transport, "postAI");
      const view = render(<Classroom api={api} />);
      vi.useFakeTimers();
      try {
        await act(async () => {
          await classroomCommands.execute({ name: "voice.toggle" });
        });
        const sendText = (text: string) => act(() => deliver(text));
        for (const text of ["打开相机", "浏览器搜索月球"]) {
          sendText(text);
          await act(async () => {
            await vi.advanceTimersByTimeAsync(450);
          });
          expect(system).toHaveBeenLastCalledWith({ text, deviceOnly: true });
          expect(
            document.body.querySelector(":scope > .fc-voice-caption"),
          ).toHaveTextContent(t("fcboard.voice_opened"));
        }
        act(() => deliver("写一个标题"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(450);
        });
        expect(
          document.body.querySelector(":scope > .fc-voice-caption"),
        ).toHaveTextContent(
          t(apiKey ? "fcboard.search_offline" : "fcboard.voice_requires_key"),
        );
        expect(handwritingText(scene)).toHaveLength(0);
        expect(post).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    },
  );

  it("cancels an in-flight drawing when the user says 不用画了", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    nativeVoice.voiceCaptureOwner.mockResolvedValue(undefined);
    nativeVoice.voiceWakeStatus.mockResolvedValue({ enabled: false });
    nativeVoice.addListener.mockResolvedValue({
      remove: () => Promise.resolve(),
    });
    nativeVoice.systemVoiceAction.mockResolvedValue({ status: "unhandled" });
    saveSettings({ ...defaults, speech: "local", apiKey: "configured" }, false);
    let deliver!: (text: string) => void;
    vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      async (onLine) => {
        deliver = (text) => onLine({ time: 0, text });
        return { stop: vi.fn(), cancel: vi.fn().mockResolvedValue(undefined) };
      },
    );
    let drawing: AbortSignal | undefined;
    const post = vi
      .spyOn(transport, "postAI")
      .mockImplementation(async (_url, _key, _body, signal) => {
        drawing = signal;
        return new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      });
    const view = render(<Classroom api={api} />);
    vi.useFakeTimers();
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      await act(async () => {
        deliver("画个好看的人脸");
        await vi.advanceTimersByTimeAsync(450);
      });
      expect(drawing?.aborted).toBe(false);
      await act(async () => {
        deliver("不用画了");
        await vi.advanceTimersByTimeAsync(450);
      });
      expect(drawing?.aborted).toBe(true);
      expect(post).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("lets the online agent choose an Activity for a complete compound request", async () => {
    saveSettings({ ...defaults, speech: "local", apiKey: "configured" }, false);
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    nativeVoice.voiceCaptureOwner.mockResolvedValue(undefined);
    nativeVoice.voiceWakeStatus.mockResolvedValue({ enabled: false });
    nativeVoice.addListener.mockResolvedValue({
      remove: () => Promise.resolve(),
    });
    const system = nativeVoice.systemVoiceAction
      .mockReset()
      .mockResolvedValueOnce({ status: "unhandled" })
      .mockResolvedValueOnce({ status: "opened" });
    let deliver!: (text: string) => void;
    vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      async (onLine) => {
        deliver = (text) => onLine({ time: 0, text });
        return { stop: vi.fn(), cancel: vi.fn().mockResolvedValue(undefined) };
      },
    );
    const request = "打开azmon购买一件毛衣，然后邮件发送链接给我的闺蜜";
    const agent = vi
      .spyOn(ai, "chat")
      .mockImplementationOnce(async (messages) => {
        expect(system).toHaveBeenCalledWith({
          text: request,
          deviceOnly: true,
        });
        expect(JSON.stringify(messages)).toContain(request);
        expect(JSON.stringify(messages)).not.toContain("image_url");
        return JSON.stringify({
          action: "commands",
          commands: [{ name: "system.action", args: { text: "open Amazon" } }],
        });
      })
      .mockResolvedValueOnce(
        JSON.stringify({
          action: "text",
          text: "亚马逊已打开。请确认收件人。",
        }),
      );
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      act(() => deliver(request));
      await waitFor(() => expect(agent).toHaveBeenCalledTimes(2));
      expect(system).toHaveBeenCalledTimes(2);
      expect(system).toHaveBeenCalledWith({ text: "open Amazon" });
    } finally {
      view.unmount();
    }
  });

  it("executes a corrective live turn and suppresses the superseded model answer", async () => {
    saveSettings(
      {
        ...defaults,
        speech: "cloud",
        speechKey: "speech-test",
        apiKey: "test",
      },
      false,
    );
    let deliver!: (text: string) => void;
    const cancelCapture = vi.fn().mockResolvedValue(undefined);
    const view = render(<Classroom api={api} />);
    const platform = vi
      .spyOn(Capacitor, "isNativePlatform")
      .mockReturnValue(true);
    const release = classroomCommands.register(
      "canvas.snapshot",
      "@internal",
      () => ({ text: "" }),
    );
    const published: string[] = [];
    vi.spyOn(duplexSpeech, "startDuplexSpeech").mockImplementation(
      async ({ caption, state }) => {
        platform.mockRestore();
        const update = (value: string) => {
          published.push(value);
          caption(value);
          state("speaking");
        };
        return {
          listen: async (transcript) => {
            deliver = (text) =>
              transcript(text, true, {
                id: text,
                finish: async (result) => {
                  if (result.answer) {
                    update(result.answer);
                  }
                },
              });
            return {
              stop: vi.fn().mockResolvedValue(undefined),
              cancel: cancelCapture,
            };
          },
          busy: () => false,
          connect: vi.fn().mockResolvedValue(undefined),
          interrupt: vi.fn().mockResolvedValue(undefined),
          cancel: vi.fn().mockResolvedValue(undefined),
        };
      },
    );
    const points = [
      [
        [100, 200],
        [150, 100],
        [200, 200],
        [100, 200],
      ],
      [
        [100, 100],
        [200, 100],
        [200, 200],
        [100, 200],
        [100, 100],
      ],
    ];
    const call = (id: string, name: string, args: object) => ({
      type: "function_call",
      name: "board_command",
      call_id: id,
      arguments: JSON.stringify({ name, args }),
    });
    let releaseOld!: () => void;
    let extendOld!: () => void;
    let releaseNew!: () => void;
    let triangleID: string;
    vi.spyOn(transport, "postAI").mockImplementation(
      async (_url, _key, body, _signal, chunk) => {
        const event = (value: object) =>
          chunk(`data: ${JSON.stringify(value)}\n\n`);
        const end = (id: string, output: unknown[]) => {
          event({
            type: "response.completed",
            response: { id, status: "completed", output },
          });
          return { status: 200, stream: true, data: "" };
        };
        const message = (text: string) => ({
          type: "message",
          content: [{ type: "output_text", text }],
        });
        if (body.previous_response_id === "triangle") {
          event({ type: "response.output_text.delta", delta: "我已经画" });
          extendOld = () =>
            event({ type: "response.output_text.delta", delta: "了三角" });
          await new Promise<void>((resolve) => {
            releaseOld = resolve;
          });
          event({ type: "response.output_text.delta", delta: "形。" });
          return end("old-reply", [message("我已经画了三角形。")]);
        }
        if (body.previous_response_id === "square") {
          await new Promise<void>((resolve) => {
            releaseNew = resolve;
          });
          event({
            type: "response.output_text.delta",
            delta: "已经换成正方形。",
          });
          return end("new-reply", [message("已经换成正方形。")]);
        }
        if (JSON.stringify(body.input).includes("正方形")) {
          return end("square", [
            call("erase", "canvas.erase", { ids: [triangleID] }),
            call("square", "canvas.ink", { strokes: points[1] }),
          ]);
        }
        return end("triangle", [
          call("triangle", "canvas.ink", { strokes: points[0] }),
        ]);
      },
    );
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      act(() => deliver("用笔迹画一个三角形轮廓"));
      await waitFor(() => expect(releaseOld).toBeDefined(), {
        timeout: 2000,
      });
      const triangle = api.getSceneElements()[0];
      triangleID = triangle.id;
      expect(triangle.type).toBe("freedraw");
      act(() => deliver("删掉三角形，画个正方形"));
      await waitFor(() => expect(releaseNew).toBeDefined(), { timeout: 2000 });
      expect(api.getSceneElements()).toEqual([
        expect.objectContaining({
          id: expect.not.stringMatching(triangleID),
          type: "freedraw",
          width: 100,
          height: 100,
        }),
      ]);
      expect(published).toEqual([]);
      await act(async () => {
        extendOld();
      });
      expect(published).toEqual([]);
      await act(async () => {
        releaseNew();
      });
      expect(published.at(-1)).toBe("已经换成正方形。");
      await act(async () => {
        releaseOld();
      });
      expect(published.at(-1)).toBe("已经换成正方形。");
      expect(published).not.toContain("我已经画了三角形。");
      expect(cancelCapture).not.toHaveBeenCalled();
    } finally {
      releaseOld?.();
      releaseNew?.();
      release();
      platform.mockRestore();
      view.unmount();
    }
  });

  it("returns the actual inserted graph IDs so the agent can select and erase it", async () => {
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await classroomCommands.execute({
          name: "canvas.text",
          args: { text: "A lesson title", presentation: "text", sourceIds: [] },
        });
      });
      const [title] = api.getSceneElements();
      await act(async () => {
        const result = (await classroomCommands.execute({
          name: "math.plot",
          args: { expression: "x^2" },
        })) as { ids: string[]; expression: string };
        expect(result.expression).toBe("x^2");
        const elements = api.getSceneElements();
        expect(result.ids.length).toBeGreaterThan(0);
        expect(
          elements.some(
            (element) => element.customData?.fcPlot?.plot.expression === "x^2",
          ),
        ).toBe(true);
        expect(
          result.ids.every((id) =>
            elements.some((element) => element.id === id),
          ),
        ).toBe(true);
        await classroomCommands.execute({
          name: "canvas.select",
          args: { ids: result.ids },
        });
        await classroomCommands.execute({
          name: "canvas.erase",
          args: { ids: result.ids },
        });
      });
      expect(api.getSceneElements().map(({ id }) => id)).toEqual([title.id]);
    } finally {
      view.unmount();
    }
  });

  it("returns committed background work only through the model’s result query", async () => {
    saveSettings(
      {
        ...defaults,
        speech: "cloud",
        speechKey: "speech-test",
        apiKey: "test",
      },
      false,
    );
    let deliver!: (text: string) => void;
    const cancelCapture = vi.fn().mockResolvedValue(undefined);
    const view = render(<Classroom api={api} />);
    const platform = vi
      .spyOn(Capacitor, "isNativePlatform")
      .mockReturnValue(true);
    let drawingReady!: () => void;
    const release = [
      classroomCommands.register("canvas.snapshot", "@internal", () => ({
        text: "",
      })),
      classroomCommands.register(
        "experiment.generate",
        "Draw after preparation",
        async () => {
          await new Promise<void>((resolve) => {
            drawingReady = resolve;
          });
          return classroomCommands.execute({
            name: "canvas.ink",
            args: {
              strokes: [
                [100, 100],
                [220, 130],
                [250, 200],
              ],
            },
          });
        },
      ),
    ];
    let read!: NonNullable<
      Parameters<typeof duplexSpeech.startDuplexSpeech>[0]["readTask"]
    >;
    const turns: duplexSpeech.VoiceResult[] = [];
    vi.spyOn(duplexSpeech, "startDuplexSpeech").mockImplementation(
      async ({ readTask }) => {
        platform.mockRestore();
        read = readTask!;
        return {
          listen: async (transcript) => {
            deliver = (text) =>
              transcript(text, true, {
                id: text,
                finish: async (result) => {
                  turns.push(result);
                },
              });
            return {
              stop: vi.fn().mockResolvedValue(undefined),
              cancel: cancelCapture,
            };
          },
          busy: () => false,
          connect: vi.fn().mockResolvedValue(undefined),
          interrupt: vi.fn().mockResolvedValue(undefined),
          cancel: vi.fn().mockResolvedValue(undefined),
        };
      },
    );
    let completeQuestion!: () => void;
    const receipts = vi.fn();
    const response = (id: string, output: unknown[]) => ({
      status: 200,
      stream: false,
      data: JSON.stringify({ id, status: "completed", output }),
    });
    vi.spyOn(transport, "postAI").mockImplementation(
      async (_url, _key, body) => {
        if (!body.tools) {
          receipts(body.messages);
          throw new Error("Unexpected proactive response request");
        }
        if (body.previous_response_id === "task-start") {
          return response("task-started", []);
        }
        if (JSON.stringify(body.input).includes("为什么有惯性")) {
          await new Promise<void>((resolve) => {
            completeQuestion = resolve;
          });
          return response("question", [
            {
              type: "function_call",
              name: "voice_answer",
              call_id: "chitchat",
              arguments: JSON.stringify({ text: "物体会保持原有的运动状态。" }),
            },
          ]);
        }
        return response("task-start", [
          {
            type: "function_call",
            name: "board_command",
            call_id: "start-task",
            arguments: JSON.stringify({
              name: "agent.start",
              args: {
                prompt: "准备一条示意线",
                command: { name: "experiment.generate", args: {} },
              },
            }),
          },
        ]);
      },
    );
    vi.useFakeTimers();
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      act(() => deliver("准备一条示意线"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(drawingReady).toBeDefined();
      expect(api.getSceneElements()).toHaveLength(0);

      act(() => deliver("为什么有惯性"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(completeQuestion).toBeDefined();
      await act(async () => {
        drawingReady();
        await vi.advanceTimersByTimeAsync(1);
      });
      const [stroke] = api.getSceneElements();
      expect(stroke.type).toBe("freedraw");
      expect(receipts).not.toHaveBeenCalled();

      await act(async () => {
        completeQuestion();
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(turns[0]).toMatchObject({
        state: "running",
        taskIds: [expect.any(String)],
      });
      expect(turns[1]).toMatchObject({
        state: "completed",
        answer: "物体会保持原有的运动状态。",
      });
      const taskId = turns[0].taskIds![0];
      await expect(
        read(taskId, false, new AbortController().signal),
      ).resolves.toMatchObject({ state: "completed", taskIds: [taskId] });
      expect(receipts).not.toHaveBeenCalled();
      expect(turns).toHaveLength(2);
      expect(cancelCapture).not.toHaveBeenCalled();
    } finally {
      drawingReady?.();
      completeQuestion?.();
      release.forEach((stop) => stop());
      platform.mockRestore();
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("keeps local cube insertion and function plotting out of background AI with no token", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    saveSettings(
      { ...defaults, speech: "local", apiKey: "", model: "" },
      false,
    );
    let deliver!: (text: string) => void;
    const cancel = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      async (onLine) => {
        deliver = (text) => onLine({ time: 0, text });
        return { stop: vi.fn().mockResolvedValue(undefined), cancel };
      },
    );
    const chat = vi.spyOn(ai, "chat");
    const view = render(<Classroom api={api} />);
    vi.useFakeTimers();
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      expect(classroomCommands.isPublic("agent.start")).toBe(true);
      act(() => deliver("帮我画个立方体"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(readWidgets(api)).toHaveLength(1);
      expect(readWidgets(api)[0].kind).toBe("cube");
      act(() => deliver("画y=a*x+1的函数图像"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      vi.useRealTimers();
      await waitFor(
        () => {
          expect(
            scene.flatMap((element) =>
              element.customData?.fcPlot ? [element.customData.fcPlot] : [],
            ),
          ).toContainEqual(expect.objectContaining({ renderer: "canvas" }));
          expect(
            document.querySelector(".fc-inline-function canvas"),
          ).not.toBeNull();
        },
        { timeout: 4000 },
      );
      expect(
        document
          .querySelector(".fc-inline-function-object")!
          .querySelector("button,input,textarea,form,nav,output"),
      ).toBeNull();
      expect(chat).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
      expect(
        (classroomCommands.read("agents") as { state: string }[]).every(
          (task) => task.state === "completed",
        ),
      ).toBe(true);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("revises the same existing title from conversation context without duplicating it", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
      matches: false,
      media,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    saveSettings(
      { ...defaults, speech: "local", apiKey: "test", model: "vision" },
      false,
    );
    let deliver!: (text: string) => void;
    vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      async (onLine) => {
        deliver = (text) => onLine({ time: 0, text });
        return {
          stop: vi.fn().mockResolvedValue(undefined),
          cancel: vi.fn().mockResolvedValue(undefined),
        };
      },
    );
    vi.spyOn(ai, "boardContext").mockResolvedValue({
      elements: [],
      text: "",
      image: undefined,
    });
    let releaseFirst!: (response: string) => void;
    let firstSignal: AbortSignal | undefined;
    const write = (text: string, lessonId?: string) =>
      JSON.stringify({
        action: "commands",
        commands: [
          {
            name: "canvas.animate",
            args: {
              ...(lessonId ? { lessonId } : {}),
              commands: [
                {
                  type: "write_text",
                  id: "title",
                  text,
                  x: 0,
                  y: 0,
                  duration: 0,
                },
              ],
            },
          },
        ],
      });
    const chat = vi
      .spyOn(ai, "chat")
      .mockImplementation(async (messages, signal) => {
        const last = messages.at(-1)?.content;
        if (typeof last === "string" && last.startsWith("我今天")) {
          firstSignal = signal;
          return new Promise((resolve) => {
            releaseFirst = resolve;
          });
        }
        if (typeof last === "string" && last.startsWith("搞错了")) {
          const lessonId = scene.find(
            (element) => element.customData?.fcTutorId === "title",
          )?.customData?.fcLessonId;
          expect(lessonId).toBeTruthy();
          expect(JSON.stringify(messages)).toContain("我今天要讲牛顿定律");
          return write("电流电阻", lessonId);
        }
        return JSON.stringify({ action: "done" });
      });
    const view = render(<Classroom api={api} />);
    vi.useFakeTimers();
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      act(() => deliver("我今天要讲牛顿定律，帮我写一个标题"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(chat).toHaveBeenCalledTimes(1);
      await act(async () => {
        releaseFirst(write("牛顿定律"));
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(firstSignal?.aborted).toBe(false);
      expect(
        scene.some(
          (element) =>
            element.type === "text" && element.originalText === "牛顿定律",
        ),
      ).toBe(true);
      act(() => deliver("搞错了，我今天讲电流电阻"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
        await vi.waitFor(() =>
          expect(
            scene.some(
              (element) =>
                element.type === "text" && element.originalText === "电流电阻",
            ),
          ).toBe(true),
        );
      });
      const writing = scene.filter(
        (element) => element.customData?.fcTutorId === "title",
      );
      expect(writing).toHaveLength(1);
      expect(writing[0]).toMatchObject({
        type: "text",
        originalText: "电流电阻",
      });
      expect(
        new Set(writing.map((element) => element.customData?.fcLessonId)).size,
      ).toBe(1);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it.each([false, true])(
    "keeps independent fallback voice jobs concurrent and cancels both on manual navigation=%s",
    async (navigate) => {
      vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
      saveSettings({ ...defaults, speech: "local", apiKey: "test" }, false);
      let deliver!: (text: string) => void;
      const capture = {
        stop: vi.fn().mockResolvedValue(undefined),
        cancel: vi.fn().mockResolvedValue(undefined),
      };
      vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
        async (onLine) => {
          deliver = (text) => onLine({ time: 0, text });
          return capture;
        },
      );
      vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: [],
        text: "",
        image: undefined,
      });
      const finish: ((value: string) => void)[] = [];
      const chat = vi
        .spyOn(ai, "chat")
        .mockImplementation((messages) =>
          messages.some((message) =>
            String(message.content).startsWith("The following is tool output"),
          )
            ? Promise.resolve(JSON.stringify({ action: "done" }))
            : new Promise((resolve) => finish.push(resolve)),
        );
      const view = render(<Classroom api={api} />);
      vi.useFakeTimers();
      try {
        await act(async () => {
          await classroomCommands.execute({ name: "voice.toggle" });
        });
        act(() => deliver("请比较牛顿定律和惯性"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
        });
        expect(chat).toHaveBeenCalledTimes(1);
        act(() => deliver("请比较质量和重量"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(500);
        });
        expect(chat).toHaveBeenCalledTimes(2);
        expect(chat.mock.calls[0][1]?.aborted).toBe(false);
        expect(chat.mock.calls[1][1]?.aborted).toBe(false);
        if (navigate) {
          act(() => classroomCommands.invalidate());
          expect(chat.mock.calls.every((call) => call[1]?.aborted)).toBe(true);
        }
        const response = (x: number) =>
          JSON.stringify({
            action: "commands",
            commands: [
              {
                name: "canvas.shapes",
                args: {
                  shapes: [
                    { type: "rectangle", x, y: 150, width: 50, height: 50 },
                  ],
                },
              },
            ],
          });
        await act(async () => {
          finish[1](response(400));
          await vi.advanceTimersByTimeAsync(10);
          finish[0](response(100));
          await vi.advanceTimersByTimeAsync(10);
        });
        expect(
          scene.filter((element) => element.type === "rectangle"),
        ).toHaveLength(navigate ? 0 : 2);
        expect(capture.cancel).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        vi.useRealTimers();
      }
    },
  );

  it("keeps the paused orb for five seconds and resumes capture before expiry", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    saveSettings({ ...defaults, speech: "local" }, false);
    const start = vi.spyOn(localSpeech, "startLocalSpeech").mockResolvedValue({
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn().mockResolvedValue(undefined),
    });
    const view = render(<Classroom api={api} />);
    vi.useFakeTimers();
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      expect(view.container.querySelector(".fc-voice-orb")).toHaveAttribute(
        "data-state",
        "paused",
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4999);
      });
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      expect(start).toHaveBeenCalledTimes(2);
      expect(view.container.querySelector(".fc-voice-orb")).toHaveAttribute(
        "data-state",
        "listening",
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30000);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(view.container.querySelector(".fc-voice-orb")).toBeNull();
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("interrupts an uncooperative model immediately, keeps listening, and lets the next spoken command write without an old answer", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    saveSettings({ ...currentSettings(), speech: "local" }, false);
    let deliver!: (text: string) => void;
    const capture = {
      stop: vi.fn().mockResolvedValue(undefined),
      cancel: vi.fn().mockResolvedValue(undefined),
    };
    vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      async (onLine) => {
        deliver = (text) => onLine({ time: 0, text });
        return capture;
      },
    );
    vi.spyOn(ai, "boardContext").mockResolvedValue({
      elements: [],
      text: "",
      image: undefined,
    });
    let reply!: (value: string) => void;
    const chat = vi.spyOn(ai, "chat").mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          reply = resolve;
        }),
    );
    const view = render(<Classroom api={api} />);
    vi.useFakeTimers();
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      act(() => deliver("重力是什么？"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(chat).toHaveBeenCalledTimes(1);
      const signal = chat.mock.calls[0][1]!;
      expect(signal.aborted).toBe(false);
      expect(view.container.querySelector(".fc-voice-orb")).toHaveAttribute(
        "data-state",
        "thinking",
      );
      act(() => deliver("停止"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(signal.aborted).toBe(true);
      expect(capture.cancel).not.toHaveBeenCalled();
      expect(view.container.querySelector(".fc-voice-orb")).toHaveAttribute(
        "data-state",
        "listening",
      );
      act(() => deliver("写一个2"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(handwritingText(scene)).toEqual(["2"]);
      await act(async () => {
        reply(JSON.stringify({ action: "text", text: "Old answer" }));
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(handwritingText(scene)).toEqual(["2"]);
      // The local handwriting shortcut must not send a second model request.
      expect(chat).toHaveBeenCalledTimes(1);
      expect(classroomCommands.read("classroom")).toMatchObject({
        listening: true,
      });
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      expect(capture.cancel).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it("keeps a turn through same-page context updates and drops it when the actual page changes", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    saveSettings({ ...defaults, speech: "local" }, false);
    let deliver!: (text: string) => void;
    const cancel = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      async (onLine) => {
        deliver = (text) => onLine({ time: 0, text });
        return { stop: vi.fn().mockResolvedValue(undefined), cancel };
      },
    );
    const view = render(<Classroom api={api} />);
    const clear = vi.fn();
    let page = 1;
    const release = [
      classroomCommands.register(
        "canvas.clear",
        "Clear the actual board",
        clear,
      ),
      classroomCommands.context("document", () => ({
        id: "course",
        page,
        ink: [],
      })),
    ];
    vi.useFakeTimers();
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      act(() => deliver("清空白板"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      act(() => {
        release[1]();
        release[1] = classroomCommands.context("document", () => ({
          id: "course",
          page,
          ink: [],
          pen: { color: "#123456" },
        }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(250);
      });
      expect(clear).toHaveBeenCalledTimes(1);
      act(() => deliver("清空白板"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      act(() => {
        page = 2;
        classroomCommands.changed("document");
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(clear).toHaveBeenCalledTimes(1);
      act(() => deliver("清空白板"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(clear).toHaveBeenCalledTimes(2);
      expect(cancel).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      release.forEach((stop) => stop());
      vi.useRealTimers();
    }
  });

  it("cancels capture that becomes ready after the user stopped listening", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    saveSettings({ ...defaults, speech: "local" }, false);
    let ready!: (handle: localSpeech.LocalSpeechHandle) => void;
    const cancel = vi.fn().mockResolvedValue(undefined);
    const start = vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      () =>
        new Promise((resolve) => {
          ready = resolve;
        }),
    );
    const view = render(<Classroom api={api} />);
    let starting!: Promise<unknown>;
    await act(async () => {
      starting = classroomCommands.execute({ name: "voice.toggle" });
      await Promise.resolve();
    });
    expect(start).toHaveBeenCalledTimes(1);
    await act(async () => {
      await classroomCommands.execute({ name: "voice.toggle" });
    });
    await act(async () => {
      ready({ stop: vi.fn().mockResolvedValue(undefined), cancel });
      await starting;
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it.each(["local", "cloud"] as const)(
    "shares %s recording transcription across multiple commands without restarting or stopping the microphone",
    async (provider) => {
      saveSettings(
        {
          ...defaults,
          speechKey: provider === "cloud" ? "speech-test" : "",
          speech: "local",
          transcription: provider,
        },
        false,
      );
      vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
      const shared = { getTracks: () => [] } as unknown as MediaStream;
      vi.spyOn(BoardRecorder.prototype, "audioStream", "get").mockReturnValue(
        shared,
      );
      vi.spyOn(BoardRecorder.prototype, "cloneAudioStream").mockReturnValue(
        shared,
      );
      let deliver!: (text: string) => void;
      let fail!: (message: string) => void;
      const stop = vi.fn().mockResolvedValue(undefined);
      const cancel = vi.fn().mockResolvedValue(undefined);
      const start = (
        provider === "cloud"
          ? vi.spyOn(cloudSpeech, "startCloudSpeech")
          : vi.spyOn(localSpeech, "startLocalSpeech")
      ).mockImplementation(async (onLine, onError) => {
        deliver = (text) => onLine({ time: 0, text });
        fail = onError;
        return { stop, cancel };
      });
      const view = render(<Classroom api={api} />);
      const clear = vi.fn();
      const release = classroomCommands.register(
        "canvas.clear",
        "Clear the actual board",
        clear,
      );
      await act(async () => {
        await classroomCommands.execute({
          name: "record.start",
          args: { mode: "audio" },
        });
      });
      vi.useFakeTimers();
      try {
        await act(async () => {
          await classroomCommands.execute({ name: "voice.toggle" });
        });
        const onTranscript = deliver;
        for (let index = 0; index < 2; index++) {
          act(() => onTranscript("清空白板"));
          await act(async () => {
            await vi.advanceTimersByTimeAsync(3000);
          });
        }
        expect(clear).toHaveBeenCalledTimes(2);
        await act(async () => {
          await classroomCommands.execute({ name: "voice.toggle" });
        });
        act(() => deliver("清空白板"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(clear).toHaveBeenCalledTimes(2);
        expect(start).toHaveBeenCalledTimes(1);
        expect(start.mock.calls[0][2]).toBe(shared);
        expect(stop).not.toHaveBeenCalled();
        expect(cancel).not.toHaveBeenCalled();
        const system = vi.spyOn(speech, "startSystemSpeech");
        await act(async () => {
          fail("HTTP 401 provider disconnected");
        });
        await act(async () => {
          await expect(
            classroomCommands.execute({ name: "voice.toggle" }),
          ).rejects.toThrow(
            t(
              "fcboard.live_transcription_is_disconnected_finish_recording_before_restarting_voice_commands",
            ),
          );
        });
        expect(system).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        release();
        vi.useRealTimers();
      }
    },
  );

  it.each(["question", "summary", "lesson"] as const)(
    "uses visible courseware for %s and includes whiteboard notes for summaries",
    async (operation) => {
      selectText("hidden board secret");
      const capture = vi
        .spyOn(ai, "boardContext")
        .mockImplementation(async () => {
          if (operation !== "summary") {
            throw new Error("hidden board capture");
          }
          return { elements: [], text: "whiteboard notes", image: undefined };
        });
      const chat = vi
        .spyOn(ai, "chat")
        .mockImplementation(async (...args) =>
          operation === "lesson"
            ? JSON.stringify({ action: "done" })
            : operation === "question"
            ? quizReply(...args)
            : "visible summary",
        )
        .mockImplementationOnce(async (...args) =>
          operation === "lesson"
            ? JSON.stringify({
                action: "commands",
                commands: [
                  {
                    name: "canvas.animate",
                    args: {
                      commands: [
                        {
                          type: "draw_rectangle",
                          id: "visible",
                          x: 10,
                          y: 10,
                          width: 40,
                          height: 30,
                          duration: 0,
                        },
                      ],
                    },
                  },
                ],
              })
            : operation === "question"
            ? quizReply(...args)
            : "visible summary",
        );
      vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
      let visibleInk: InkStroke[] = [];
      const draw = vi.fn();
      const text = vi.fn();
      const stops = [
        classroomCommands.context("document", () => ({
          id: "course",
          name: "visible.pdf",
          page: 2,
          ink: visibleInk,
          selection: [],
          text: "visible courseware",
          viewport: { left: 0, top: 0, scroll: 0 },
        })),
        classroomCommands.context("document.layout", () => ({
          scale: 1,
          viewport: { left: 16, top: 16, right: 1200, bottom: 700 },
          obstacles: [],
        })),
        classroomCommands.register("document.strokes", "@internal", (args) => {
          const written = validateInkInput(args.strokes).map((points) => ({
            id: crypto.randomUUID(),
            points,
            color: "#000000",
            width: 2,
          }));
          visibleInk = [...visibleInk, ...written];
          classroomCommands.changed("document");
          return { ids: written.map((stroke) => stroke.id) };
        }),
        classroomCommands.register("document.snapshot", "@internal", () => ({
          name: "visible.pdf",
          page: 2,
          text: "visible courseware",
          image: "data:image/png;base64,visible",
        })),
        classroomCommands.register("document.draw", "@internal", draw),
        classroomCommands.register("document.text", "@internal", text),
      ];
      const view = render(<Classroom api={api} />);
      try {
        if (operation === "question") {
          await act(async () => {
            await classroomCommands.execute({ name: "assistant.open" });
          });
          expect(draw).not.toHaveBeenCalled();
          expect(visibleInk).toHaveLength(0);
          fireEvent.change(
            await screen.findByRole("textbox", {
              name: t("fcboard.quizForm.supplement"),
            }),
            { target: { value: "根据当前课件出1道题" } },
          );
          fireEvent.click(
            screen.getByRole("button", {
              name: t("fcboard.quizForm.generate"),
            }),
          );
          await waitFor(() =>
            expect(
              screen.getByTitle(
                String(
                  (classroomCommands.read("quiz") as { title?: string })
                    ?.title || "",
                ),
              ),
            ).toBeVisible(),
          );
          expect(text).not.toHaveBeenCalled();
        } else {
          await act(async () => {
            await classroomCommands.execute(
              operation === "summary"
                ? { name: "canvas.summary" }
                : { name: "agent.start", args: { prompt: "讲解这张课件" } },
            );
          });
          if (operation === "summary") {
            expect(
              screen.getByRole("dialog", { name: t("fcboard.ai_summary") }),
            ).toHaveTextContent("visible summary");
            expect(text).not.toHaveBeenCalled();
          } else {
            await waitFor(() => expect(draw).toHaveBeenCalled());
          }
        }
        if (operation === "summary") {
          expect(capture).not.toHaveBeenCalled();
          expect(chat.mock.calls[0][3]?.pdf?.filename).toBe(
            "whiteboard-1-1.pdf",
          );
        } else {
          expect(capture).not.toHaveBeenCalled();
        }
        expect(JSON.stringify(chat.mock.calls[0][0])).toContain(
          operation === "question"
            ? "根据当前课件出1道题"
            : "visible courseware",
        );
        expect(JSON.stringify(chat.mock.calls[0][0])).not.toContain(
          "hidden board secret",
        );
        expect(api.updateScene).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        stops.forEach((stop) => stop());
      }
    },
  );

  it.each(
    (["board", "document"] as const).flatMap((surface) =>
      (["local", "cloud"] as const).flatMap((backend) =>
        (
          [
            ["+", "15"],
            ["-", "9"],
            ["×", "36"],
            ["÷", "4"],
          ] as const
        ).map(([operator, answer]) => ({ surface, backend, operator, answer })),
      ),
    ),
  )(
    "writes a $backend $surface vertical $operator result below its bar without an equals prefix",
    async ({ surface, backend, operator, answer }) => {
      saveSettings({ ...currentSettings(), mathRecognition: backend }, false);
      vi.spyOn(digitalInk, "hasDigitalInk").mockReturnValue(
        backend === "local",
      );
      const native = vi
        .spyOn(digitalInk, "recognizeDigitalInk")
        .mockResolvedValueOnce(["12"])
        .mockResolvedValueOnce([`${operator}3`]);
      const chat = vi
        .spyOn(ai, "chat")
        .mockResolvedValue(JSON.stringify({ latex: `12\n${operator}3\n----` }));
      const captured = vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: [],
        text: "",
        image: "data:image/png;base64,source",
      });
      const strokes = columnStrokes("column");
      const document = {
        id: "column-page",
        page: 1,
        ink: strokes,
        selection: strokes.map((stroke) => stroke.id),
      };
      const text = vi.fn();
      const snapshot = vi.fn(() => ({
        image: "data:image/png;base64,document",
        imageViewport: { left: 0, top: 0, right: 1000, bottom: 800 },
      }));
      const crop = vi
        .spyOn(ai, "cropImage")
        .mockResolvedValue("data:image/png;base64,column");
      const stops =
        surface === "document"
          ? [
              classroomCommands.context("document", () => document),
              classroomCommands.register(
                "document.snapshot",
                "@internal",
                snapshot,
              ),
              classroomCommands.register("document.draw", "@internal", vi.fn()),
              classroomCommands.register("document.text", "@internal", text),
            ]
          : [];
      if (surface === "board") {
        scene = columnElements("column");
        selected = Object.fromEntries(
          scene.map((element) => [element.id, true]),
        );
      }
      const source = [...scene];
      const view = render(<Classroom api={api} />);
      try {
        await act(async () => {
          await expect(
            classroomCommands.execute({ name: "math.calculate" }),
          ).resolves.toMatchObject({ answer });
        });
        if (surface === "document") {
          expect(text).toHaveBeenCalledWith({
            text: answer,
            signal: expect.any(AbortSignal),
            presentation: "match",
            placement: "column",
            sourceIds: document.selection,
            sourceSignature: documentSourceSignature(strokes),
            sourceLines: 2,
          });
          expect(api.updateScene).not.toHaveBeenCalled();
        } else {
          const output = scene.filter(
            (element) => !source.some((input) => input.id === element.id),
          );
          expect(handwritingText(output).join("\n")).toBe(answer);
          const bounds = getCommonBounds(output);
          expect(bounds[1]).toBeGreaterThan(225);
          expect(bounds[2]).toBeCloseTo(200);
        }
        const captureCount =
          backend === "cloud" && surface === "document" ? 1 : 0;
        expect(snapshot).toHaveBeenCalledTimes(captureCount);
        expect(crop).toHaveBeenCalledTimes(captureCount);
        if (captureCount) {
          expect(JSON.stringify(chat.mock.calls[0][0])).toContain(
            "data:image/png;base64,column",
          );
        }
        if (backend === "local") {
          expect(native).toHaveBeenCalledTimes(2);
          expect(chat).not.toHaveBeenCalled();
          expect(captured).not.toHaveBeenCalled();
        } else {
          expect(chat).toHaveBeenCalledTimes(1);
          expect(native).not.toHaveBeenCalled();
        }
      } finally {
        view.unmount();
        stops.forEach((stop) => stop());
      }
    },
  );

  it.each(["board", "document"] as const)(
    "keeps %s calculations independent and cancels only a deleted source, even if OCR ignores abort",
    async (surface) => {
      const first = columnStrokes("first");
      const second = columnStrokes("second", 500);
      const document = {
        id: "independent",
        page: 1,
        ink: [...first, ...second],
        selection: first.map((stroke) => stroke.id),
      };
      const text = vi.fn();
      const stops =
        surface === "document"
          ? [
              classroomCommands.context("document", () => document),
              classroomCommands.register(
                "document.snapshot",
                "@internal",
                vi.fn(),
              ),
              classroomCommands.register("document.draw", "@internal", vi.fn()),
              classroomCommands.register("document.text", "@internal", text),
            ]
          : [];
      if (surface === "board") {
        scene = [...columnElements("first"), ...columnElements("second", 500)];
        selected = Object.fromEntries(first.map((stroke) => [stroke.id, true]));
      }
      const finish: ((value: string) => void)[] = [];
      const recognize = vi
        .spyOn(ocr, "recognizeHandwriting")
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              finish.push(resolve);
            }),
        );
      const view = render(<Classroom api={api} />);
      try {
        let a!: Promise<unknown>;
        let b!: Promise<unknown>;
        act(() => {
          a = classroomCommands.execute({
            name: "math.calculate",
            args: { sourceIds: first.map((stroke) => stroke.id) },
          });
        });
        act(() => {
          document.selection = second.map((stroke) => stroke.id);
          if (surface === "board") {
            selected = Object.fromEntries(
              second.map((stroke) => [stroke.id, true]),
            );
            change.forEach((listener) => listener());
          } else {
            classroomCommands.changed("document");
          }
          b = classroomCommands.execute({
            name: "math.calculate",
            args: { sourceIds: second.map((stroke) => stroke.id) },
          });
        });
        await act(async () => {
          await Promise.resolve();
        });
        expect(recognize).toHaveBeenCalledTimes(2);
        expect(recognize.mock.calls[0][1].aborted).toBe(false);
        await act(async () => {
          finish[1]("12+3");
          await expect(b).resolves.toMatchObject({ answer: "15" });
        });
        expect(recognize.mock.calls[0][1].aborted).toBe(false);
        const output =
          surface === "document" ? text.mock.calls.length : scene.length - 6;
        expect(output).toBeGreaterThan(0);
        await act(async () => {
          if (surface === "document") {
            document.ink = document.ink.filter(
              (stroke) => !stroke.id.startsWith("first"),
            );
            classroomCommands.changed("document");
          } else {
            scene = scene.filter((element) => !element.id.startsWith("first"));
            change.forEach((listener) => listener());
          }
          await expect(a).resolves.toEqual({ cancelled: true });
        });
        expect(recognize.mock.calls[0][1].aborted).toBe(true);
        await act(async () => {
          finish[0]("99+99");
          await Promise.resolve();
        });
        expect(
          surface === "document" ? text.mock.calls.length : scene.length - 3,
        ).toBe(output);
      } finally {
        view.unmount();
        stops.forEach((stop) => stop());
      }
    },
  );

  it("keeps a committed courseware answer when its own insertion clears selection", async () => {
    const strokes = columnStrokes("commit");
    const document = {
      id: "commit",
      page: 1,
      ink: strokes,
      selection: strokes.map((stroke) => stroke.id),
    };
    const stops = [
      classroomCommands.context("document", () => document),
      classroomCommands.register("document.snapshot", "@internal", vi.fn()),
      classroomCommands.register("document.draw", "@internal", vi.fn()),
      classroomCommands.register("document.text", "@internal", () => {
        document.selection = [];
        document.ink = [
          ...strokes,
          {
            id: "answer",
            points: [[120, 250]],
            color: "#101010",
            width: 2,
            text: "15",
          },
        ];
        classroomCommands.changed("document");
      }),
    ];
    vi.spyOn(ocr, "recognizeHandwriting").mockResolvedValue("12+3");
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await expect(
          classroomCommands.execute({ name: "math.calculate" }),
        ).resolves.toMatchObject({ answer: "15" });
      });
    } finally {
      view.unmount();
      stops.forEach((stop) => stop());
    }
  });

  it("provides cancellable local mathematics to the agent without inserting an answer", async () => {
    const view = render(<Classroom api={api} />);
    try {
      await expect(
        classroomCommands.execute({
          name: "math.evaluate",
          args: { expression: "0.1+0.2" },
        }),
      ).resolves.toEqual({ expression: "0.1+0.2", answer: "0.3" });
      await expect(
        classroomCommands.execute({
          name: "math.evaluate",
          args: { expression: "import(1)" },
        }),
      ).rejects.toThrow();
      const cancel = new AbortController();
      cancel.abort();
      await expect(
        classroomCommands.execute({
          name: "math.evaluate",
          args: { expression: "1+1", signal: cancel.signal },
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      expect(api.updateScene).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it("calculates explicit courseware math without capturing or recognizing handwriting", async () => {
    const recognize = vi.spyOn(ocr, "recognizeHandwriting");
    const capture = vi.spyOn(ai, "boardContext");
    const snapshot = vi.fn();
    const text = vi.fn();
    const stops = [
      classroomCommands.context("document", () => ({
        id: "course",
        page: 1,
        ink: [],
      })),
      classroomCommands.register("document.snapshot", "@internal", snapshot),
      classroomCommands.register("document.draw", "@internal", vi.fn()),
      classroomCommands.register("document.text", "@internal", text),
    ];
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await expect(
          classroomCommands.execute({
            name: "math.calculate",
            args: { expression: "1+1=" },
          }),
        ).resolves.toEqual({ expression: "1+1", answer: "2" });
      });
      expect(text).toHaveBeenCalledWith({
        text: "1+1 = 2",
        signal: expect.any(AbortSignal),
      });
      expect(snapshot).not.toHaveBeenCalled();
      expect(recognize).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();
      expect(api.updateScene).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      stops.forEach((stop) => stop());
    }
  });

  it.each([false, true])(
    "uses selected raw courseware ink and rejects a changed source (%s)",
    async (changeSource) => {
      const stroke: InkStroke = {
        id: "equation",
        points: [
          [10, 40],
          [100, 40],
        ],
        width: 2,
        color: "#101010",
      };
      const document = {
        id: "course",
        page: 1,
        ink: [stroke],
        selection: [stroke.id],
        region: [
          [20, 20],
          [80, 60],
        ],
      };
      let finish!: (text: string) => void;
      const recognize = vi
        .spyOn(ocr, "recognizeHandwriting")
        .mockImplementation(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
      const snapshot = vi.fn();
      const text = vi.fn();
      const stops = [
        classroomCommands.context("document", () => document),
        classroomCommands.register("document.snapshot", "@internal", snapshot),
        classroomCommands.register("document.draw", "@internal", vi.fn()),
        classroomCommands.register("document.text", "@internal", text),
      ];
      const view = render(<Classroom api={api} />);
      try {
        let request!: Promise<unknown>;
        act(() => {
          request = classroomCommands.execute({ name: "math.calculate" });
        });
        expect(recognize).toHaveBeenCalledWith(
          expect.any(Function),
          expect.any(AbortSignal),
          expect.any(Function),
          "math",
          undefined,
          [
            [
              [20, 40],
              [80, 40],
            ],
          ],
        );
        await act(async () => {
          await classroomCommands.execute({
            name: "panel.open",
            args: { panel: "files" },
          });
        });
        fireEvent.click(
          screen.getByRole("button", { name: t("fcboard.close_tool_panel") }),
        );
        if (changeSource) {
          document.selection = [];
        }
        await act(async () => {
          finish("1+1=");
          await expect(request).resolves.toEqual(
            changeSource
              ? { cancelled: true }
              : { expression: "1+1", answer: "2" },
          );
        });
        if (changeSource) {
          expect(text).not.toHaveBeenCalled();
        } else {
          expect(text).toHaveBeenCalledWith({
            text: "2",
            signal: expect.any(AbortSignal),
            presentation: "match",
            placement: "inline",
            sourceIds: [stroke.id],
            sourceSignature: documentSourceSignature([stroke]),
            sourceLines: 1,
          });
        }
        expect(snapshot).not.toHaveBeenCalled();
        expect(api.updateScene).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        stops.forEach((stop) => stop());
      }
    },
  );

  it("lets an independent agent inspect courseware, calculate and write through real tools", async () => {
    const capture = vi
      .spyOn(ai, "boardContext")
      .mockRejectedValue(new Error("hidden board"));
    const chat = vi
      .spyOn(ai, "chat")
      .mockResolvedValueOnce(
        JSON.stringify({
          action: "commands",
          commands: [
            { name: "canvas.inspect" },
            { name: "math.evaluate", args: { expression: "0.1+0.2" } },
          ],
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          action: "commands",
          commands: [
            {
              name: "canvas.animate",
              args: {
                commands: [
                  {
                    type: "write_text",
                    id: "decimal",
                    text: "0.1+0.2=0.3",
                    x: 10,
                    y: 10,
                    duration: 0,
                  },
                ],
              },
            },
          ],
        }),
      )
      .mockResolvedValue('{"action":"done"}');
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const draw = vi.fn();
    const stops = [
      classroomCommands.context("document", () => ({
        id: "course",
        name: "decimals.pdf",
        page: 2,
        ink: [],
        text: "小数加法",
      })),
      classroomCommands.context("document.layout", () => ({
        scale: 1,
        viewport: { left: 16, top: 16, right: 984, bottom: 584 },
      })),
      classroomCommands.register("document.snapshot", "@internal", () => ({
        name: "decimals.pdf",
        page: 2,
        text: "小数加法",
        image: "data:image/png;base64,visible",
      })),
      classroomCommands.register("document.draw", "@internal", draw),
    ];
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await classroomCommands.execute({
          name: "agent.start",
          args: { prompt: "讲解小数加法，先核算0.1+0.2" },
        });
      });
      await waitFor(() => expect(draw).toHaveBeenCalled());
      expect(chat).toHaveBeenCalledTimes(3);
      const observed = chat.mock.calls[1][0]
        .map((message) => message.content)
        .join("\n");
      expect(observed).toContain('"answer":"0.3"');
      expect(observed).toContain('"kind":"document"');
      expect(
        chat.mock.calls[2][0].some(
          (message) =>
            typeof message.content === "string" &&
            message.content.includes('"answer":"0.3"'),
        ),
      ).toBe(true);
      expect(String(chat.mock.calls[0][0][0].content)).toContain(
        "independent whiteboard task agent",
      );
      await waitFor(() =>
        expect(
          (classroomCommands.read("agents") as { state: string }[])[0].state,
        ).toBe("completed"),
      );
      expect(classroomCommands.read("teacher")).toBeUndefined();
      expect(capture).not.toHaveBeenCalled();
      expect(api.updateScene).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      stops.forEach((stop) => stop());
    }
  });

  it("shows the newest quiz while an older independent request finishes later", async () => {
    let finish!: (value: string) => void;
    const chat = vi
      .spyOn(ai, "chat")
      .mockImplementationOnce((_messages, _signal, _settings, options) => {
        options?.chatSearch?.(generatedQuiz.sources);
        return new Promise((resolve) => {
          finish = resolve;
        });
      })
      .mockImplementation(async (...args) => quizReply(...args));
    render(<Classroom api={api} />);
    await act(async () => {
      await classroomCommands.execute({ name: "assistant.open" });
    });
    fireEvent.click(
      await screen.findByRole("button", {
        name: t("fcboard.quizForm.generate"),
      }),
    );
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(5));
    await act(async () => {
      await classroomCommands.execute({ name: "assistant.open" });
    });
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: t("fcboard.quizForm.title") }),
      ).getByRole("button", { name: t("fcboard.quizForm.generate") }),
    );
    await waitFor(() =>
      expect(
        screen.getByTitle(
          String(
            (classroomCommands.read("quiz") as { title?: string })?.title || "",
          ),
        ),
      ).toBeVisible(),
    );
    await act(async () => {
      finish(
        JSON.stringify({ ...generatedQuiz.questions[0], needsImage: false }),
      );
    });
    expect(
      screen.getByTitle(
        String(
          (classroomCommands.read("quiz") as { title?: string })?.title || "",
        ),
      ),
    ).toBeVisible();
    expect(scene).toHaveLength(0);
  });

  it.each(["fourline", "mindmap"] as const)(
    "inserts %s and enables writing in visible courseware without touching the hidden board",
    async (kind) => {
      const tool = vi.fn();
      const insert = vi.fn();
      const release = [
        classroomCommands.register("document.draw", "@internal", () => {}),
        classroomCommands.register("document.insertion", "@internal", insert),
        classroomCommands.register("document.tool", "@internal", tool),
      ];
      try {
        render(<Classroom api={api} />);
        await act(async () => {
          await classroomCommands.execute({
            name: "insert.object",
            args: { kind },
          });
        });
        expect(insert).toHaveBeenCalledTimes(1);
        expect(tool).toHaveBeenCalledWith({ tool: "freedraw" });
        expect(api.updateScene).not.toHaveBeenCalled();
      } finally {
        release.forEach((dispose) => dispose());
      }
    },
  );

  it.each(["local", "system"] as const)(
    "hands %s voice commands into recording and back without losing the ongoing assistant",
    async (provider) => {
      if (provider === "local") {
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
      }
      await saveRecordings([]);
      saveSettings(
        {
          ...defaults,
          transcription: provider,
          speech: provider,
        },
        false,
      );
      vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
      vi.spyOn(BoardRecorder.prototype, "stop").mockResolvedValue({
        blob: new Blob(["recorded"], { type: "audio/webm" }),
        duration: 6,
      });
      const stream = { getTracks: () => [] } as unknown as MediaStream;
      vi.spyOn(BoardRecorder.prototype, "audioStream", "get").mockReturnValue(
        stream,
      );
      vi.spyOn(BoardRecorder.prototype, "cloneAudioStream").mockReturnValue(
        stream,
      );
      const callbacks: ((text: string) => void)[] = [];
      const cancel = vi.fn().mockResolvedValue(undefined);
      const stop = vi.fn().mockResolvedValue(undefined);
      const start =
        provider === "system"
          ? vi
              .spyOn(speech, "startSystemSpeech")
              .mockImplementation(async (onText) => {
                callbacks.push(onText);
                return stop;
              })
          : vi
              .spyOn(localSpeech, "startLocalSpeech")
              .mockImplementation(async (onLine) => {
                callbacks.push((text) => onLine({ text, time: 0 }));
                return { stop, cancel };
              });
      const view = render(<Classroom api={api} />);
      const clear = vi.fn();
      const release = classroomCommands.register(
        "canvas.clear",
        "clear",
        clear,
      );
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      vi.useFakeTimers();
      try {
        act(() => callbacks[0]("开始录制"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });

        expect(BoardRecorder.prototype.start).toHaveBeenCalledTimes(1);
        expect(start).toHaveBeenCalledTimes(2);
        expect(provider === "system" ? stop : cancel).toHaveBeenCalledTimes(1);
        // A late result from the old microphone must not enter the recording queue.
        act(() => callbacks[0]("清屏"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(clear).not.toHaveBeenCalled();
        act(() => callbacks[1]("清屏"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(clear).toHaveBeenCalledTimes(1);
        act(() => callbacks[1]("停止录制"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(BoardRecorder.prototype.stop).toHaveBeenCalledTimes(1);
        await act(async () => {
          await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(3));
        });
        expect((await loadRecordings())[0].transcript).toContainEqual(
          expect.objectContaining({ text: "清屏" }),
        );
        act(() => callbacks[2]("清屏"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(clear).toHaveBeenCalledTimes(2);
        expect(
          view.container.querySelector(".fc-voice-orb"),
        ).toBeInTheDocument();
      } finally {
        view.unmount();
        release();
        vi.useRealTimers();
        await saveRecordings([]);
      }
    },
  );

  it.each(["local", "system"] as const)(
    "keeps %s commands listening through recording pause and resume while omitting paused speech from the media timeline",
    async (provider) => {
      if (provider === "local") {
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
      }
      await saveRecordings([]);
      saveSettings(
        {
          ...defaults,
          transcription: provider,
          speech: provider,
        },
        false,
      );
      vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
      const pause = vi
        .spyOn(BoardRecorder.prototype, "pause")
        .mockImplementation(() => {});
      const resume = vi
        .spyOn(BoardRecorder.prototype, "resume")
        .mockImplementation(() => {});
      vi.spyOn(BoardRecorder.prototype, "stop").mockResolvedValue({
        blob: new Blob(["recorded"], { type: "audio/webm" }),
        duration: 12,
      });
      const callbacks: {
        line: (text: string, time: number) => void;
        started: number;
      }[] = [];
      const stop = vi.fn().mockResolvedValue(undefined);
      const cancel = vi.fn().mockResolvedValue(undefined);
      const start =
        provider === "system"
          ? vi
              .spyOn(speech, "startSystemSpeech")
              .mockImplementation(async (onText) => {
                callbacks.push({
                  line: (text) => onText(text),
                  started: Date.now(),
                });
                return stop;
              })
          : vi
              .spyOn(localSpeech, "startLocalSpeech")
              .mockImplementation(async (onLine) => {
                callbacks.push({
                  line: (text, time) => onLine({ text, time }),
                  started: Date.now(),
                });
                return { stop, cancel };
              });
      const view = render(<Classroom api={api} />);
      const clear = vi.fn();
      const release = classroomCommands.register(
        "canvas.clear",
        "clear",
        clear,
      );
      const execute = vi.spyOn(classroomCommands, "execute");
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      vi.useFakeTimers();
      const say = async (text: string, index = 1) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
        act(() =>
          callbacks[index].line(
            text,
            (Date.now() - callbacks[index].started) / 1000,
          ),
        );
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
      };
      try {
        act(() => callbacks[0].line("开始录制", 0));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });

        expect(start).toHaveBeenCalledTimes(2);
        if (provider === "local") {
          expect(start.mock.calls[1][2]).toBeInstanceOf(NativeRecording);
        }
        await say("暂停录制");
        expect(pause).toHaveBeenCalledTimes(1);
        const pauseRequest = execute.mock.calls.find(
          ([command]) => command.name === "record.pause",
        )![0];
        expect((pauseRequest.args!.signal as AbortSignal).aborted).toBe(false);
        await say("清屏");
        expect(clear).toHaveBeenCalledTimes(1);
        expect(resume).not.toHaveBeenCalled();
        await say("继续录制");
        expect(resume).toHaveBeenCalledTimes(1);
        const resumeRequest = execute.mock.calls.find(
          ([command]) => command.name === "record.resume",
        )![0];
        expect((resumeRequest.args!.signal as AbortSignal).aborted).toBe(false);
        expect(start).toHaveBeenCalledTimes(2);
        expect(provider === "system" ? stop : cancel).toHaveBeenCalledTimes(1);
        await say("清屏");
        expect(clear).toHaveBeenCalledTimes(2);
        await say("停止录制");
        await act(async () => {
          await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(3));
        });
        const saved = (await loadRecordings())[0];
        const clearLines = saved.transcript.filter(
          (line) => line.text === "清屏",
        );
        expect(clearLines).toHaveLength(1);
        expect(clearLines[0].time).toBeCloseTo(7.55, 3);
        expect(saved.transcript.some((line) => line.text === "继续录制")).toBe(
          false,
        );
        await say("清屏", 2);
        expect(clear).toHaveBeenCalledTimes(3);
      } finally {
        view.unmount();
        release();
        vi.useRealTimers();
        await saveRecordings([]);
      }
    },
  );

  it.each(["local", "system"] as const)(
    "releases failed %s command capture while paused and restarts on the same recording without accepting late callbacks",
    async (provider) => {
      if (provider === "local") {
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
      }
      saveSettings(
        { ...defaults, speech: provider, transcription: provider },
        false,
      );
      vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
      vi.spyOn(BoardRecorder.prototype, "pause").mockImplementation(() => {});
      const resume = vi
        .spyOn(BoardRecorder.prototype, "resume")
        .mockImplementation(() => {});
      const callbacks: {
        line: (text: string) => void;
        fail: (message: string) => void;
      }[] = [];
      const stop = vi.fn().mockResolvedValue(undefined);
      const cancel = vi.fn().mockResolvedValue(undefined);
      const start =
        provider === "system"
          ? vi
              .spyOn(speech, "startSystemSpeech")
              .mockImplementation(async (onText, onError) => {
                callbacks.push({ line: onText, fail: onError });
                return stop;
              })
          : vi
              .spyOn(localSpeech, "startLocalSpeech")
              .mockImplementation(async (onLine, onError) => {
                callbacks.push({
                  line: (text) => onLine({ text, time: 0 }),
                  fail: onError,
                });
                return { stop, cancel };
              });
      const view = render(<Classroom api={api} />);
      const clear = vi.fn();
      const release = classroomCommands.register(
        "canvas.clear",
        "clear",
        clear,
      );
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      vi.useFakeTimers();
      try {
        act(() => callbacks[0].line("开始录制"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        const recordingInput = start.mock.calls[1][2];
        if (provider === "local") {
          expect(recordingInput).toBeInstanceOf(NativeRecording);
        }
        act(() => callbacks[1].line("暂停录制"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        let finishRelease = () => {};
        if (provider === "local") {
          cancel.mockImplementationOnce(
            () =>
              new Promise<void>((resolve) => {
                finishRelease = resolve;
              }),
          );
        }
        await act(async () => {
          callbacks[1].fail("capture disconnected");
          await Promise.resolve();
        });
        expect(provider === "system" ? stop : cancel).toHaveBeenCalledTimes(2);
        act(() => callbacks[1].line("清屏"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(clear).not.toHaveBeenCalled();
        let restarting!: Promise<unknown>;
        await act(async () => {
          restarting = classroomCommands.execute({ name: "voice.toggle" });
          await Promise.resolve();
        });
        if (provider === "local") {
          expect(start).toHaveBeenCalledTimes(2);
        }
        await act(async () => {
          finishRelease();
          await restarting;
        });
        expect(start).toHaveBeenCalledTimes(3);
        if (provider === "local") {
          expect(start.mock.calls[2][2]).toBe(recordingInput);
        }
        act(() => callbacks[2].line("继续录制"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(resume).toHaveBeenCalledTimes(1);
        expect(start).toHaveBeenCalledTimes(3);
        act(() => callbacks[2].line("清屏"));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3000);
        });
        expect(clear).toHaveBeenCalledTimes(1);
      } finally {
        view.unmount();
        release();
        vi.useRealTimers();
      }
    },
  );

  it("stops command listening manually while paused and resumes only transcription on the same recording", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    saveSettings(
      { ...defaults, speech: "local", transcription: "local" },
      false,
    );
    vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
    vi.spyOn(BoardRecorder.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(BoardRecorder.prototype, "resume").mockImplementation(() => {});
    const callbacks: ((text: string) => void)[] = [];
    const cancel = vi.fn().mockResolvedValue(undefined);
    const start = vi
      .spyOn(localSpeech, "startLocalSpeech")
      .mockImplementation(async (onLine) => {
        callbacks.push((text) => onLine({ text, time: 0 }));
        return { stop: vi.fn().mockResolvedValue(undefined), cancel };
      });
    const view = render(<Classroom api={api} />);
    const clear = vi.fn();
    const release = classroomCommands.register("canvas.clear", "clear", clear);
    await act(async () => {
      await classroomCommands.execute({ name: "voice.toggle" });
    });
    vi.useFakeTimers();
    try {
      act(() => callbacks[0]("开始录制"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      await act(async () => {
        await classroomCommands.execute({ name: "record.pause" });
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      expect(cancel).toHaveBeenCalledTimes(2);
      expect(start).toHaveBeenCalledTimes(2);
      const recordingInput = start.mock.calls[1][2];
      expect(recordingInput).toBeInstanceOf(NativeRecording);
      act(() => callbacks[1]("清屏"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(clear).not.toHaveBeenCalled();
      await act(async () => {
        await classroomCommands.execute({ name: "record.resume" });
      });
      expect(start).toHaveBeenCalledTimes(3);
      expect(start.mock.calls[2][2]).toBe(recordingInput);
      act(() => callbacks[2]("清屏"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(clear).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      release();
      vi.useRealTimers();
    }
  });

  it("handles consecutive recording commands without waiting for a new render", async () => {
    vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
    vi.spyOn(BoardRecorder.prototype, "stop").mockResolvedValue({
      blob: new Blob(["voice"], { type: "audio/webm" }),
      duration: 1,
    });
    render(<Classroom api={api} />);
    await act(async () => {
      await classroomCommands.execute({
        name: "record.start",
        args: { mode: "audio" },
      });
      await classroomCommands.execute({ name: "record.stop" });
    });
    expect(BoardRecorder.prototype.stop).toHaveBeenCalledTimes(1);
  });

  it("shows partial transcript while recording and preserves only completed words in the saved timeline", async () => {
    await saveRecordings([]);
    saveSettings(
      { ...defaults, speech: "local", transcription: "local" },
      false,
    );
    vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
    vi.spyOn(BoardRecorder.prototype, "stop").mockResolvedValue({
      blob: new Blob(["audio"], { type: "audio/webm" }),
      duration: 4,
    });
    let final!: (line: { time: number; text: string }) => void;
    let partial!: (line: { time: number; text: string } | null) => void;
    vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      async (onLine, _error, _stream, _activity, onInterim) => {
        final = onLine;
        partial = onInterim!;
        return {
          stop: async () => final({ time: 1, text: "牛顿第二定律" }),
          cancel: vi.fn(),
        };
      },
    );
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await classroomCommands.execute({
          name: "record.start",
          args: { mode: "audio" },
        });
      });
      act(() => partial({ time: 1, text: "牛顿第二" }));
      expect(
        screen.getByRole("dialog", { name: t("fcboard.recording") }),
      ).toBeVisible();
      expect(screen.getByRole("log")).toHaveTextContent("牛顿第二");
      await act(async () => {
        await classroomCommands.execute({ name: "record.stop" });
      });
      const [saved] = await loadRecordings();
      expect(saved.transcript.map((line) => line.text)).toEqual([
        "牛顿第二定律",
      ]);
      expect(screen.queryByText("牛顿第二")).not.toBeInTheDocument();
      act(() => partial({ time: 3, text: "迟到结果" }));
      expect(screen.queryByText("迟到结果")).not.toBeInTheDocument();
    } finally {
      view.unmount();
      await saveRecordings([]);
    }
  });

  it("shows each saved utterance inside its own read-only seek bubble", async () => {
    await saveRecordings([
      {
        id: "dialogue",
        title: "Recording dialogue",
        created: 1000,
        duration: 9,
        mode: "audio",
        blob: new Blob(["voice"], { type: "audio/webm" }),
        transcript: [
          { time: 1, speaker: "2:0", text: "First speaker" },
          { time: 3, speaker: "2:1", text: "Second speaker" },
        ],
        summary: "",
      },
    ]);
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "record.open" });
      });
      fireEvent.click(
        await screen.findByRole("button", { name: /Recording dialogue/ }),
      );
      const detail = await screen.findByRole("dialog", {
        name: "Recording dialogue",
      });
      expect(
        within(detail).getByRole("button", { name: /First speaker/ }),
      ).toHaveAttribute("data-speaker", "0");
      expect(
        within(detail).getByRole("button", { name: /Second speaker/ }),
      ).toHaveAttribute("data-speaker", "1");
      const header = detail.querySelector<HTMLDivElement>(
        ".fc-floating-actions",
      )!;
      const controls = within(header);
      const fullscreen = controls.getByRole("button", {
        name: t("fcboard.fullscreen"),
      });
      const saveAs = controls.getByRole("button", {
        name: t("buttons.saveAs"),
      });
      const download = controls.getByRole("button", {
        name: t("fcboard.download_recording"),
      });
      for (const action of [saveAs, download]) {
        expect(action).toHaveTextContent("");
        expect(
          action.compareDocumentPosition(fullscreen) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
      const first = within(detail).getByRole("button", {
        name: /First speaker/,
      });
      expect(first.querySelector(".fc-recording-line-text")).toHaveTextContent(
        "First speaker",
      );
      expect(
        within(detail).queryByRole("button", { name: t("buttons.edit") }),
      ).toBeNull();
      expect(
        within(detail).queryByRole("button", {
          name: t("fcboard.transcribe_transcribe_again"),
        }),
      ).toBeNull();
      fireEvent.click(first);
      expect((await loadRecordings())[0].transcript).toEqual([
        { time: 1, speaker: "2:0", text: "First speaker" },
        { time: 3, speaker: "2:1", text: "Second speaker" },
      ]);
    } finally {
      view.unmount();
      await saveRecordings([]);
    }
  });

  it("stops media promptly, drains final speech and persists the video, transcript and AI summary together", async () => {
    await saveRecordings([]);
    saveSettings(
      { ...defaults, apiKey: "test", speech: "local", transcription: "local" },
      false,
    );
    const order: string[] = [];
    vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
    vi.spyOn(BoardRecorder.prototype, "stop").mockImplementation(async () => {
      order.push("media");
      return {
        blob: new Blob(["video"], { type: "video/webm" }),
        duration: 12,
      };
    });
    const speech = vi
      .spyOn(localSpeech, "startLocalSpeech")
      .mockImplementation(async (onLine) => ({
        stop: async () => {
          order.push("speech");
          onLine({ time: 10, text: "F=ma" });
        },
        cancel: vi.fn(),
      }));
    const exported = vi
      .spyOn(recordingExport, "autoSaveRecording")
      .mockResolvedValue({ saved: true });
    const chat = vi.spyOn(ai, "chat").mockImplementation(async () => {
      const [preserved] = await loadRecordings();
      expect(preserved.blob.size).toBe(5);
      expect(preserved.summary).toBe("");
      expect(exported).not.toHaveBeenCalled();
      return "Force equals mass times acceleration.";
    });
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await classroomCommands.execute({
          name: "record.start",
          args: { mode: "screen" },
        });
      });
      await waitFor(() => expect(speech).toHaveBeenCalledTimes(1));
      await act(async () => {
        await classroomCommands.execute({ name: "record.stop" });
      });
      expect(order).toEqual(["media", "speech"]);
      const saved = await loadRecordings();
      expect(saved).toHaveLength(1);
      expect(saved[0].blob.size).toBe(5);
      expect(saved[0].transcript).toContainEqual(
        expect.objectContaining({ text: "F=ma" }),
      );
      expect(saved[0].summary).toBe("Force equals mass times acceleration.");
      expect(exported).toHaveBeenCalledTimes(1);
      expect(exported).toHaveBeenCalledWith(
        expect.objectContaining({
          summary: "Force equals mass times acceleration.",
          transcript: saved[0].transcript,
          blob: saved[0].blob,
        }),
      );
      expect(JSON.stringify(chat.mock.calls[0][0])).toContain("F=ma");
      const recordings = screen.getByRole("dialog", {
        name: t("fcboard.recording"),
      });
      expect(recordings).toBeVisible();
      expect(within(recordings).getByRole("listitem")).toBeVisible();
      await act(async () => {
        await classroomCommands.execute({
          name: "record.open",
          args: { id: saved[0].id },
        });
      });
      expect(
        screen.getByRole("button", { name: t("buttons.saveAs") }),
      ).toBeEnabled();
    } finally {
      view.unmount();
      await saveRecordings([]);
    }
  });

  it.each([false, true])(
    "automatically exports final custom transcription once even when summary fails=%s",
    async (failSummary) => {
      await saveRecordings([]);
      saveSettings(
        {
          ...defaults,
          transcription: "custom",
          speechEndpoint: "https://speech.test/audio/transcriptions",
          apiKey: "test",
        },
        false,
      );
      vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
      vi.spyOn(BoardRecorder.prototype, "stop").mockResolvedValue({
        blob: new Blob(["custom-media"], { type: "audio/webm" }),
        duration: 6,
      });
      const finalTranscript = [{ time: 1, text: "final custom transcript" }];
      vi.spyOn(speech, "transcribe").mockResolvedValue(finalTranscript);
      const chat = vi.spyOn(ai, "chat");
      if (failSummary) {
        chat.mockRejectedValue(new Error("summary service unavailable"));
      } else {
        chat.mockResolvedValue("final custom summary");
      }
      const exported = vi
        .spyOn(recordingExport, "autoSaveRecording")
        .mockResolvedValue({ saved: true });
      const view = render(<Classroom api={api} />);
      try {
        await act(async () => {
          await classroomCommands.execute({
            name: "record.start",
            args: { mode: "audio" },
          });
          await classroomCommands.execute({ name: "record.stop" });
        });
        expect(exported).toHaveBeenCalledTimes(1);
        expect(exported).toHaveBeenCalledWith(
          expect.objectContaining({
            transcript: finalTranscript,
            summary: failSummary ? "" : "final custom summary",
          }),
        );
        expect(exported.mock.calls[0][0].blob.size).toBe(12);
        expect((await loadRecordings())[0].transcript).toEqual(finalTranscript);
      } finally {
        view.unmount();
        await saveRecordings([]);
      }
    },
  );

  it("keeps screen recording behind the board with pause, resume, restore and stop in its floating controls", async () => {
    await saveRecordings([]);
    saveSettings(
      { ...defaults, speech: "local", transcription: "local" },
      false,
    );
    vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
    const pause = vi
      .spyOn(BoardRecorder.prototype, "pause")
      .mockImplementation(() => {});
    const resume = vi
      .spyOn(BoardRecorder.prototype, "resume")
      .mockImplementation(() => {});
    const stop = vi.spyOn(BoardRecorder.prototype, "stop").mockResolvedValue({
      blob: new Blob(["media"], { type: "audio/webm" }),
      duration: 2,
    });
    const drain = vi.fn().mockResolvedValue(undefined);
    const speech = vi.spyOn(localSpeech, "startLocalSpeech").mockResolvedValue({
      stop: drain,
      cancel: vi.fn().mockResolvedValue(undefined),
    });
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "record.open" });
        await classroomCommands.execute({
          name: "record.start",
          args: { mode: "screen" },
        });
      });
      const panel = await screen.findByRole("dialog", {
        name: t("fcboard.recording"),
      });
      fireEvent.click(
        within(panel).getByRole("button", { name: t("buttons.close") }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: t("fcboard.recording_pause") }),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: t("fcboard.recording_resume") }),
        ).toBeEnabled(),
      );
      expect(pause).toHaveBeenCalledTimes(1);
      expect(drain).toHaveBeenCalledTimes(1);
      fireEvent.click(
        screen.getByRole("button", { name: t("fcboard.recording_resume") }),
      );
      await waitFor(() => expect(speech).toHaveBeenCalledTimes(2));
      expect(resume).toHaveBeenCalledTimes(1);
      fireEvent.click(
        screen.getByRole("button", {
          name: t("fcboard.restore_recording_window"),
        }),
      );
      expect(
        screen.getByRole("dialog", { name: t("fcboard.recording") }),
      ).toBeVisible();
      expect(stop).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: t("buttons.close") }));
      expect(
        screen.queryByRole("dialog", { name: t("fcboard.recording") }),
      ).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: t("fcboard.stop_recording") }),
      );
      await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
      expect(
        screen.getByRole("dialog", { name: t("fcboard.recording") }),
      ).toBeVisible();
      await waitFor(async () => expect(await loadRecordings()).toHaveLength(1));
    } finally {
      view.unmount();
      await saveRecordings([]);
    }
  });

  it("waits for a paused transcription tail when stopped, without losing the final line", async () => {
    await saveRecordings([]);
    saveSettings(
      { ...defaults, speech: "local", transcription: "local" },
      false,
    );
    vi.spyOn(BoardRecorder.prototype, "start").mockResolvedValue(undefined);
    vi.spyOn(BoardRecorder.prototype, "pause").mockImplementation(() => {});
    const stop = vi.spyOn(BoardRecorder.prototype, "stop").mockResolvedValue({
      blob: new Blob(["media"], { type: "audio/webm" }),
      duration: 2,
    });
    let finish!: () => void;
    vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      async (onLine) => ({
        stop: () =>
          new Promise<void>((resolve) => {
            finish = () => {
              onLine({ time: 1, text: "Final words before pause" });
              resolve();
            };
          }),
        cancel: vi.fn().mockResolvedValue(undefined),
      }),
    );
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await classroomCommands.execute({
          name: "record.start",
          args: { mode: "audio" },
        });
      });
      fireEvent.click(
        screen.getByRole("button", { name: t("fcboard.recording_pause") }),
      );
      fireEvent.click(
        screen.getByRole("button", { name: t("fcboard.stop_recording") }),
      );
      await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
      expect(
        screen.getByRole("dialog", { name: t("fcboard.recording") }),
      ).toBeVisible();
      expect(await loadRecordings()).toHaveLength(0);
      await act(async () => finish());
      await waitFor(async () =>
        expect((await loadRecordings())[0]?.transcript).toContainEqual(
          expect.objectContaining({ text: "Final words before pause" }),
        ),
      );
      expect(stop).toHaveBeenCalledTimes(1);
      await act(async () => {
        await classroomCommands.execute({ name: "record.open" });
      });
      expect(
        screen.getByRole("dialog", { name: t("fcboard.recording") }),
      ).toBeVisible();
      expect(
        screen.queryByText("Final words before pause"),
      ).not.toBeInTheDocument();
    } finally {
      view.unmount();
      await saveRecordings([]);
    }
  });

  it("drains Android microphone audio queued before native capture finishes", async () => {
    await saveRecordings([]);
    saveSettings(
      { ...defaults, apiKey: "", speech: "local", transcription: "local" },
      false,
    );
    vi.spyOn(BoardRecorder.prototype, "start").mockImplementation(
      async function (this: BoardRecorder, mode) {
        this.native = new NativeRecording(mode);
      },
    );
    let mediaFinished!: () => void;
    const stop = vi.spyOn(BoardRecorder.prototype, "stop").mockImplementation(
      () =>
        new Promise((resolve) => {
          mediaFinished = () =>
            resolve({
              blob: new Blob(["media"], { type: "audio/mp4" }),
              duration: 2,
            });
        }),
    );
    const stopSpeech = vi.fn().mockResolvedValue(undefined);
    let deliverFinalWords!: () => void;
    vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
      async (onLine) => {
        deliverFinalWords = () =>
          onLine({ time: 1, text: "Final native audio" });
        return {
          stop: stopSpeech,
          cancel: vi.fn().mockResolvedValue(undefined),
        };
      },
    );
    vi.spyOn(recordingExport, "autoSaveRecording").mockResolvedValue({
      saved: true,
    });
    const view = render(<Classroom api={api} />);
    try {
      await act(async () => {
        await classroomCommands.execute({
          name: "record.start",
          args: { mode: "audio" },
        });
      });
      fireEvent.click(
        screen.getByRole("button", { name: t("fcboard.stop_recording") }),
      );
      await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
      expect(stopSpeech).not.toHaveBeenCalled();
      await act(async () => {
        deliverFinalWords();
        mediaFinished();
      });
      await waitFor(async () =>
        expect((await loadRecordings())[0]?.transcript).toContainEqual(
          expect.objectContaining({ text: "Final native audio" }),
        ),
      );
      expect(stopSpeech).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
      await saveRecordings([]);
    }
  });

  it("automatically saves model changes and keeps keys in the session unless remembering is enabled", async () => {
    saveSettings({ ...defaults, apiKey: "test", model: "saved-model" }, false);
    render(<Classroom api={api} />);
    await act(async () => {
      await classroomCommands.execute({
        name: "panel.open",
        args: { panel: "settings" },
      });
    });
    const model = screen.getByDisplayValue("saved-model");
    expect(model).toHaveAttribute("readonly");
    fireEvent.doubleClick(model);
    expect(model).not.toHaveAttribute("readonly");
    fireEvent.change(model, { target: { value: "updated-model" } });
    fireEvent.blur(model);
    expect(currentSettings().model).toBe("updated-model");
    expect(currentSettings().apiKey).toBe("test");
    expect(JSON.parse(localStorage.getItem("fcboard-settings")!).apiKey).toBe(
      "",
    );
    expect(
      screen.queryByRole("button", { name: t("fcboard.save_settings") }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: t("fcboard.test_current_settings"),
      }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: t(
          "fcboard.remember_keys_on_this_device_avoid_on_shared_displays",
        ),
      }),
    );
    expect(JSON.parse(localStorage.getItem("fcboard-settings")!).apiKey).toBe(
      "test",
    );
  });

  it("keeps ordinary selections on the canvas without additional AI controls", async () => {
    selectText("课堂笔记");
    render(<Classroom api={api} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(scene).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector(".fc-dock, .fc-toolbar-context")).toBeNull();
    for (const name of [
      "计算选区",
      "绘制函数",
      "调节函数",
      "选区 AI",
      "总结选区",
    ]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });
  it("preserves handwriting selection without cloud calls or error popups before AI is configured", async () => {
    saveSettings({ ...defaults, autoMath: false }, false);
    const ink = API.createElement({
      type: "freedraw",
      x: 100,
      y: 100,
      points: [pointFrom(0, 0), pointFrom(40, 30)],
    });
    scene = [ink];
    selected = { [ink.id]: true };
    const chat = vi.spyOn(ai, "chat");
    render(<Classroom api={api} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(chat).not.toHaveBeenCalled();
    expect(scene).toEqual([ink]);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("never sends handwriting requests on selection or idle even with old autoMath settings", async () => {
    saveSettings(
      { ...defaults, autoMath: true, apiKey: "test", model: "test" },
      false,
    );
    const ink = API.createElement({
      type: "freedraw",
      x: 100,
      y: 100,
      points: [pointFrom(0, 0), pointFrom(40, 30)],
    });
    scene = [ink];
    selected = { [ink.id]: true };
    const chat = vi.spyOn(ai, "chat");
    const recognize = vi.spyOn(ocr, "recognizeHandwriting");
    render(<Classroom api={api} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 2100));
    });
    expect(chat).not.toHaveBeenCalled();
    expect(recognize).not.toHaveBeenCalled();
    expect(
      screen.getByRole("toolbar", { name: t("fcboard.selection_actions") }),
    ).toBeVisible();
    expect(screen.getAllByRole("button", { name: "AI" })).toHaveLength(1);
    for (const label of ["calculate", "questions"]) {
      expect(
        screen.queryByRole("button", {
          name: t(`fcboard.${label}` as "fcboard.calculate"),
        }),
      ).toBeNull();
    }
    expect(scene).toEqual([ink]);
  });

  it("toggles the original AI submenu without capturing or recognizing until an action is chosen", () => {
    selectText("draw a dog");
    const capture = vi.spyOn(ai, "boardContext");
    const recognize = vi.spyOn(ocr, "recognizeHandwriting");
    const generate = vi.spyOn(images, "generateImage");
    render(<Classroom api={api} />);
    const trigger = screen.getByRole("button", { name: "AI" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menu", { name: "AI" })).toBeVisible();
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      t("fcboard.selection_question"),
      t("fcboard.selection_creative"),
      t("fcboard.selection_quiz"),
    ]);
    fireEvent.click(trigger);
    expect(screen.queryByRole("menu", { name: "AI" })).toBeNull();
    expect(capture).not.toHaveBeenCalled();
    expect(recognize).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it("keeps a concurrent answer running when Creative returns for the same selection", async () => {
    selectText("question and sketch");
    const source = scene[0];
    vi.spyOn(ai, "boardContext").mockResolvedValue({
      elements: scene,
      text: "question and sketch",
      image: "data:image/png;base64,selection" as DataURL,
    });
    let answer!: (text: string) => void;
    const chat = vi
      .spyOn(ai, "chat")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          prompt: "a garden sketch",
          transparent: false,
          sketch: null,
        }),
      );
    vi.spyOn(images, "generateImage").mockResolvedValue({
      dataURL: "data:image/png;base64,generated" as DataURL,
      mimeType: "image/png",
      width: 400,
      height: 300,
    });
    render(<Classroom api={api} />);
    const choose = (action: "question" | "creative") => {
      fireEvent.click(screen.getByRole("button", { name: "AI" }));
      fireEvent.click(
        screen.getByRole("menuitem", {
          name: t(`fcboard.selection_${action}`),
        }),
      );
    };
    choose("question");
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    choose("creative");
    await waitFor(() =>
      expect(scene.some((element) => element.type === "image")).toBe(true),
    );
    expect(scene).toContainEqual(source);
    expect(chat.mock.calls[0][1]).toMatchObject({ aborted: false });
    await act(async () =>
      answer(JSON.stringify({ question: "question and sketch", answer: "42" })),
    );
    expect(
      scene.some((element) => element.type === "text" && element.text === "42"),
    ).toBe(true);
  });

  it.each(["success", "error", "changed"])(
    "routes settled Creative through one visual reading and one image request and preserves source until a current result: %s",
    async (outcome) => {
      selectText("a dog with a garden background");
      const source = scene[0];
      const capture = vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: scene,
        text: "a dog with a garden background",
        image: "data:image/png;base64,selected" as DataURL,
      });
      const recognize = vi.spyOn(ocr, "recognizeHandwriting");
      const chat = vi.spyOn(ai, "chat").mockResolvedValue(
        JSON.stringify({
          prompt: "a dog with a garden background",
          transparent: false,
          sketch: null,
        }),
      );
      let complete!: (image: images.GeneratedImage) => void;
      let fail!: (error: Error) => void;
      const generate = vi.spyOn(images, "generateImage").mockImplementation(
        () =>
          new Promise((resolve, reject) => {
            complete = resolve;
            fail = reject;
          }),
      );
      render(<Classroom api={api} />);
      fireEvent.click(screen.getByRole("button", { name: "AI" }));
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        fireEvent.click(
          screen.getByRole("menuitem", {
            name: t("fcboard.selection_creative"),
          }),
        );
        await act(async () => vi.advanceTimersByTimeAsync(0));
        expect(chat).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
      await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
      expect(scene).toEqual([source]);
      expect(api.addFiles).not.toHaveBeenCalled();
      expect(generate).toHaveBeenCalledWith(
        "a dog with a garden background",
        expect.any(AbortSignal),
        {
          transparent: false,
          referenceImage: undefined,
        },
      );
      if (outcome === "changed") {
        act(() => {
          scene = [];
          selected = {};
          change.forEach((listener) => listener());
        });
      }
      await act(async () => {
        if (outcome === "error") {
          fail(new Error("image unavailable"));
        } else {
          complete({
            dataURL: "data:image/png;base64,full-result" as DataURL,
            mimeType: "image/png",
            width: 400,
            height: 300,
          });
        }
      });
      if (outcome !== "error") {
        await waitFor(() => expect(scene).toHaveLength(1));
        expect(scene[0].type).toBe("image");
        expect(api.addFiles).toHaveBeenCalledWith([
          expect.objectContaining({
            dataURL: "data:image/png;base64,full-result",
          }),
        ]);
      } else {
        expect(scene).toEqual([source]);
        expect(api.addFiles).not.toHaveBeenCalled();
      }
      expect(capture).toHaveBeenCalledWith(api, false, [source], undefined);
      expect(recognize).not.toHaveBeenCalled();
      expect(chat).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { prompt: "画一只小狗", drawing: false },
    { prompt: "写实的苹果", drawing: true },
    { prompt: "只画一个苹果，无背景", drawing: true },
  ])(
    "routes raw selected writing and sketches by their actual content: %j",
    async (description) => {
      const ink = {
        ...API.createElement({
          type: "freedraw",
          x: 100,
          y: 100,
          points: [pointFrom(0, 0), pointFrom(40, 30)],
        }),
        updated: Date.now() - 3000,
      };
      scene = [ink];
      selected = { [ink.id]: true };
      const image = "data:image/png;base64,selected" as DataURL;
      vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: scene,
        text: "",
        image,
      });
      const box = description.drawing
        ? { left: 0, top: 0, right: 0.8, bottom: 0.8 }
        : null;
      const transparent = description.prompt.includes("无背景");
      const crop = vi
        .spyOn(ai, "cropImage")
        .mockResolvedValue("data:image/png;base64,cropped" as DataURL);
      const read = vi.spyOn(ai, "chat").mockResolvedValue(
        JSON.stringify({
          prompt: description.prompt,
          sketch: box,
          transparent,
        }),
      );
      const generate = vi.spyOn(images, "generateImage").mockResolvedValue({
        dataURL: "data:image/png;base64,generated" as DataURL,
        mimeType: "image/png",
        width: 400,
        height: 300,
      });
      render(<Classroom api={api} />);
      fireEvent.click(screen.getByRole("button", { name: "AI" }));
      fireEvent.click(
        screen.getByRole("menuitem", { name: t("fcboard.selection_creative") }),
      );
      await waitFor(() => expect(scene[0]?.type).toBe("image"));
      expect(read).toHaveBeenCalledTimes(1);
      if (box) {
        expect(crop).toHaveBeenCalledWith(image, box, expect.any(AbortSignal));
      } else {
        expect(crop).not.toHaveBeenCalled();
      }
      expect(generate).toHaveBeenCalledWith(
        description.prompt,
        expect.any(AbortSignal),
        {
          referenceImage: box ? "data:image/png;base64,cropped" : undefined,
          transparent,
        },
      );
    },
  );

  it("keeps a casually circled table free of automatic object-property popups", async () => {
    await renderInsertion(api, insertionDefaults("table", { x: 100, y: 100 }));
    const original = api.getAppState;
    vi.spyOn(api, "getAppState").mockImplementation(() => ({
      ...original(),
      activeTool: { ...original().activeTool, type: "lasso", customType: null },
      whiteboardSelection: {
        bounds: { left: 80, top: 80, right: 480, bottom: 300 },
        elementIds: Object.keys(selected),
      },
    }));
    const recognize = vi.spyOn(ocr, "recognizeHandwriting");
    render(<Classroom api={api} />);
    expect(
      screen.getByRole("toolbar", { name: t("fcboard.selection_actions") }),
    ).toBeVisible();
    expect(
      screen.queryByRole("dialog", { name: t("fcboard.table") }),
    ).toBeNull();
    expect(recognize).not.toHaveBeenCalled();
  });

  it("uses one language selector and opens handwriting packs as its child page", async () => {
    render(<Classroom api={api} />);
    await act(async () => {
      await classroomCommands.execute({ name: "board.settings" });
    });
    fireEvent.click(screen.getByText(t("fcboard.language")));
    expect(
      screen.queryByRole("combobox", {
        name: t("fcboard.handwriting_language"),
      }),
    ).toBeNull();
    expect(
      screen.getByRole("combobox", { name: t("buttons.selectLanguage") }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.languagePacks.title") }),
    );
    await waitFor(() =>
      expect(
        document.querySelector(
          ".fc-panel[data-settings-page='languagePacks'] .fc-language-pack-inline",
        ),
      ).not.toBeNull(),
    );
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.back") }));
    expect(
      screen.getByRole("combobox", { name: t("buttons.selectLanguage") }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
  });

  it("preserves the factory search action beside the single AI entry", async () => {
    const ink = API.createElement({
      type: "freedraw",
      x: 100,
      y: 100,
      points: [pointFrom(0, 0), pointFrom(40, 30)],
    });
    scene = [ink];
    selected = { [ink.id]: true };
    const recognize = vi
      .spyOn(ocr, "recognizeHandwriting")
      .mockResolvedValue("Newton laws");
    const open = vi.fn();
    const stop = classroomCommands.register("search.open", "@internal", open);
    const view = render(<SelectionActions api={api} />);
    try {
      expect(screen.getAllByRole("button", { name: "AI" })).toHaveLength(1);
      fireEvent.click(
        screen.getByRole("button", { name: t("fcboard.search") }),
      );
      await waitFor(() =>
        expect(open).toHaveBeenCalledWith({
          keyword: "Newton laws",
        }),
      );
      expect(recognize).toHaveBeenCalledTimes(1);
      expect(scene).toEqual([ink]);
    } finally {
      view.unmount();
      stop();
    }
  });

  it.each([false, true])(
    "searches mixed ink and text without losing text or duplicating raster transcription (raster=%s)",
    async (raster) => {
      const ink = API.createElement({
        type: "freedraw",
        x: 100,
        y: 100,
        points: [pointFrom(0, 0), pointFrom(40, 30)],
      });
      const text = convertToFcboardElements([
        { type: "text", text: " laws", x: 160, y: 100 },
      ])[0];
      scene = [ink, text];
      selected = { [ink.id]: true, [text.id]: true };
      const capture = vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: scene,
        text: " laws",
        image: "data:image/png;base64,cA==" as DataURL,
      });
      const recognize = vi
        .spyOn(ocr, "recognizeHandwriting")
        .mockImplementation(async (image) => {
          if (raster && typeof image === "function") {
            await image();
          }
          return raster ? "Newton laws" : "Newton";
        });
      const open = vi.fn();
      const stop = classroomCommands.register("search.open", "@internal", open);
      const view = render(<SelectionActions api={api} />);
      try {
        fireEvent.click(
          screen.getByRole("button", { name: t("fcboard.search") }),
        );
        await waitFor(() =>
          expect(open).toHaveBeenCalledWith({
            keyword: "Newton laws",
          }),
        );
        expect(recognize.mock.calls[0][5]).toHaveLength(1);
        expect(capture).toHaveBeenCalledTimes(raster ? 1 : 0);
        expect(scene).toEqual([ink, text]);
      } finally {
        view.unmount();
        stop();
      }
    },
  );

  it.each([false, true])(
    "searches mixed courseware ink and text once and excludes diagram trajectories (raster=%s)",
    async (raster) => {
      const raw: InkStroke = {
        id: "raw-ink",
        points: [
          [100, 100],
          [140, 130],
        ],
        width: 2,
        color: "#000",
        fcInk: { version: 2, pen: "hard", unit: 1 },
      };
      const note: InkStroke = {
        id: "typed",
        points: [[160, 100]],
        text: " laws",
        width: 2,
        color: "#000",
      };
      const plot: InkStroke = {
        id: "plot",
        points: [
          [180, 100],
          [220, 140],
        ],
        width: 2,
        color: "#000",
        plot: {
          id: "function",
          plot: { ...defaultPlot, expression: "x" },
          position: { x: 180, y: 100 },
          origin: { x: 180, y: 100 },
        },
      };
      const resource: InkStroke = {
        id: "resource",
        points: [[240, 100]],
        width: 2,
        color: "#000",
        resource: { ...interactiveResource, width: 100, height: 100 },
      };
      const doc = {
        name: "lesson.pdf",
        page: 1,
        ink: [raw, note, plot, resource],
        selection: [raw.id, note.id, plot.id, resource.id],
        region: [
          [80, 80],
          [360, 80],
          [360, 240],
          [80, 240],
        ],
        viewport: { left: 0, top: 0, width: 1000, height: 600, scroll: 0 },
      };
      const release = classroomCommands.context("document", () => doc);
      const snapshot = vi.fn(() => ({
        image: "data:image/png;base64,page",
        imageViewport: { left: 0, top: 0, right: 1000, bottom: 1200 },
      }));
      const stopSnapshot = classroomCommands.register(
        "document.snapshot",
        "@internal",
        snapshot,
      );
      vi.spyOn(ai, "cropImage").mockResolvedValue(
        "data:image/png;base64,crop" as DataURL,
      );
      const recognize = vi
        .spyOn(ocr, "recognizeHandwriting")
        .mockImplementation(async (capture) => {
          if (raster && typeof capture === "function") {
            await capture();
          }
          return raster ? "Newton laws" : "Newton";
        });
      const open = vi.fn();
      const stopOpen = classroomCommands.register(
        "search.open",
        "@internal",
        open,
      );
      const view = render(<SelectionActions api={api} />);
      try {
        fireEvent.click(
          screen.getByRole("button", { name: t("fcboard.search") }),
        );
        await waitFor(() =>
          expect(open).toHaveBeenCalledWith({
            keyword: "Newton laws",
          }),
        );
        expect(recognize.mock.calls[0][5]).toEqual([raw.points]);
        expect(snapshot).toHaveBeenCalledTimes(raster ? 1 : 0);
        expect(doc.ink).toEqual([raw, note, plot, resource]);
      } finally {
        view.unmount();
        stopOpen();
        stopSnapshot();
        release();
      }
    },
  );

  it.each(["complete", "manual transition", "agent cancelled"])(
    "keeps independent task ownership across dynamic file navigation (%s)",
    async (outcome) => {
      vi.spyOn(window, "matchMedia").mockImplementation((media) => ({
        matches: false,
        media,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));
      localStorage.setItem(
        "fcboard-teaching",
        JSON.stringify({ lens: "captions" }),
      );
      vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: [],
        text: "question",
        image: undefined,
      });
      const chat = vi
        .spyOn(ai, "chat")
        .mockResolvedValueOnce(
          JSON.stringify({
            action: "commands",
            commands: [
              { name: "files.open", args: { name: "lesson.pdf" } },
              { name: "document.next" },
            ],
          }),
        )
        .mockResolvedValueOnce(
          JSON.stringify({
            action: "commands",
            commands: [
              {
                name: "canvas.animate",
                args: {
                  commands: [
                    {
                      type: "write_text",
                      id: "page-title",
                      text: "Newton",
                      x: 50,
                      y: 60,
                      duration: 0,
                    },
                    {
                      type: "draw_rectangle",
                      id: "page-two",
                      x: 10,
                      y: 20,
                      width: 30,
                      height: 40,
                      duration: 0,
                    },
                  ],
                },
              },
            ],
          }),
        )
        .mockResolvedValue(JSON.stringify({ action: "done" }));
      const view = render(<Classroom api={api} />);
      const stops: (() => void)[] = [];
      let finishOpen!: () => void;
      let owner!: AbortSignal;
      const next = vi.fn((args) => {
        owner = args.signal as AbortSignal;
        visible = { ...visible!, page: 2 };
        classroomCommands.invalidate(owner);
        classroomCommands.changed("document");
      });
      let visible:
        | { id: string; name: string; page: number; ink: InkStroke[] }
        | undefined;
      const draw = vi.fn();
      const open = vi.fn(async (args) => {
        owner = args.signal as AbortSignal;
        classroomCommands.invalidate(owner);
        visible = { id: "dynamic-file", name: "lesson.pdf", page: 1, ink: [] };
        stops.push(
          classroomCommands.context("document", () => visible),
          classroomCommands.register("document.next", "next", next),
          classroomCommands.register("document.draw", "@internal", (args) =>
            draw(visible!.page, args),
          ),
          classroomCommands.context("document.layout", () => ({
            scale: 1,
            viewport: { left: 16, top: 16, right: 1200, bottom: 700 },
            obstacles: [],
          })),
        );
        await new Promise<void>((resolve) => {
          finishOpen = resolve;
        });
        owner.throwIfAborted();
        return visible;
      });
      try {
        expect(classroomCommands.has("document.next")).toBe(false);
        stops.push(classroomCommands.register("files.open", "open", open));
        let task!: { id: string };
        await act(async () => {
          task = (await classroomCommands.execute({
            name: "agent.start",
            args: { prompt: "讲解牛顿定律并准备课件" },
          })) as { id: string };
        });
        await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
        expect(owner.aborted).toBe(false);
        if (outcome === "manual transition") {
          act(() => classroomCommands.invalidate());
        } else if (outcome === "agent cancelled") {
          await act(async () => {
            await classroomCommands.execute({
              name: "agent.cancel",
              args: { id: task.id },
            });
          });
        }
        await act(async () => {
          finishOpen();
        });
        if (outcome === "complete") {
          await waitFor(() => expect(draw).toHaveBeenCalled());
          expect(screen.queryAllByRole("alert")).toEqual([]);
          expect(classroomCommands.read("teacher")).toBeUndefined();
          expect(next).toHaveBeenCalledTimes(1);
          expect(draw).toHaveBeenCalled();
          expect(draw.mock.calls.every(([page]) => page === 2)).toBe(true);
          expect(draw).toHaveBeenCalledWith(
            2,
            expect.objectContaining({
              commandId: "page-title",
              progress: 1,
              shapes: expect.any(Array),
            }),
          );
          expect(chat).toHaveBeenCalledTimes(3);
        } else {
          await waitFor(() => expect(owner.aborted).toBe(true));
          expect(next).not.toHaveBeenCalled();
          expect(draw).not.toHaveBeenCalled();
          expect(chat).toHaveBeenCalledTimes(1);
        }
      } finally {
        finishOpen?.();
        view.unmount();
        stops.reverse().forEach((stop) => stop());
      }
    },
  );

  it.each([
    "生成一个人口增长可视化",
    "可视化比较 y=x+1 和 y=1/x",
    "生成力与加速度交互HTML可视化",
  ])(
    "plans %s through available tools and inserts the actual generated resource",
    async (spoken) => {
      vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
      saveSettings({ ...defaults, speech: "local", apiKey: "test" }, false);
      let deliver!: (text: string) => void;
      vi.spyOn(localSpeech, "startLocalSpeech").mockImplementation(
        async (onLine) => {
          deliver = (text) => onLine({ time: 0, text });
          return {
            stop: vi.fn().mockResolvedValue(undefined),
            cancel: vi.fn().mockResolvedValue(undefined),
          };
        },
      );
      vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: [],
        text: "",
        image: undefined,
      });
      const chart = spoken.includes("HTML")
        ? interactiveResource
        : spoken.includes("比较")
        ? { ...comparisonVisualization, title: "函数比较" }
        : {
            title: "人口增长示意",
            mode: "vega-lite",
            spec: {
              title: "人口增长示意",
              data: {
                values: [
                  { year: 0, population: 100 },
                  { year: 10, population: 200 },
                ],
              },
              mark: "line",
              encoding: {
                x: { field: "year", type: "quantitative" },
                y: { field: "population", type: "quantitative" },
                tooltip: [{ field: "year" }, { field: "population" }],
              },
              params: [
                {
                  name: "zoom",
                  select: { type: "interval", encodings: ["x", "y"] },
                  bind: "scales",
                },
              ],
            },
          };
      const chat = vi.spyOn(ai, "chat").mockImplementation(async (messages) => {
        if (
          String(messages[0]?.content).includes(
            "choose the fastest reliable available tools",
          )
        ) {
          return JSON.stringify(
            messages.length > 2
              ? { action: "done" }
              : {
                  action: "commands",
                  commands: [
                    {
                      name: "agent.start",
                      args: {
                        prompt: spoken,
                        command: {
                          name: "resources.generate",
                          args: { prompt: spoken },
                        },
                      },
                    },
                  ],
                },
          );
        }
        if (
          String(messages.at(-1)?.content).startsWith(
            "Background task tool receipts:",
          )
        ) {
          return '{"text":""}';
        }
        return JSON.stringify(chart);
      });
      const view = render(<Classroom api={api} />);
      try {
        await act(async () => {
          await classroomCommands.execute({ name: "voice.toggle" });
        });
        act(() => deliver(spoken));
        await waitFor(
          () =>
            expect(
              scene.some(
                (element) => element.customData?.fcInteractiveResource,
              ),
            ).toBe(true),
          { timeout: 4000 },
        );
        const resource = scene.find(
          (element) => element.customData?.fcInteractiveResource,
        )!.customData!.fcInteractiveResource;
        expect(resource.visualization).toEqual(
          "spec" in chart ? { mode: chart.mode, spec: chart.spec } : undefined,
        );
        expect(resource.html).toContain(
          spoken.includes("HTML")
            ? "force.addEventListener"
            : spoken.includes("比较")
            ? "A (0.62, 1.62)"
            : "人口增长示意",
        );
        const work = chat.mock.calls.filter(
          ([messages]) =>
            !String(messages.at(-1)?.content).startsWith(
              "Background task tool receipts:",
            ),
        );
        expect(work).toHaveLength(3);
        expect(
          chat.mock.calls.some(([messages]) =>
            String(messages[0]?.content).includes(
              spoken.includes("HTML") ? "self-contained HTML" : "Vega-Lite",
            ),
          ),
        ).toBe(true);
      } finally {
        view.unmount();
        for (const item of await generatedResources()) {
          await deleteGeneratedResource(item.id);
        }
      }
    },
  );

  it("keeps a cloud spoken turn through its owned file and page changes", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    saveSettings(
      {
        ...defaults,
        endpoint: "https://example.com/v1/responses",
        apiKey: "ark",
        speech: "cloud",
        speechKey: "speech-test",
      },
      false,
    );
    let deliver!: (text: string) => void;
    const chat = vi
      .spyOn(ai, "chat")
      .mockResolvedValueOnce(
        JSON.stringify({
          action: "commands",
          commands: [{ name: "files.open", args: { name: "Physics.pptx" } }],
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          action: "commands",
          commands: [{ name: "document.next" }],
        }),
      )
      .mockResolvedValueOnce(JSON.stringify({ action: "observe" }))
      .mockResolvedValue(JSON.stringify({ action: "done" }));
    const view = render(<Classroom api={api} />);
    const platform = vi
      .spyOn(Capacitor, "isNativePlatform")
      .mockReturnValue(true);
    vi.spyOn(duplexSpeech, "startDuplexSpeech").mockImplementation(async () => {
      platform.mockRestore();
      return {
        connect: vi.fn().mockResolvedValue(undefined),
        listen: async (receive) => {
          deliver = (text) =>
            receive(text, true, { id: "courseware", finish: vi.fn() });
          return {
            stop: vi.fn().mockResolvedValue(undefined),
            cancel: vi.fn().mockResolvedValue(undefined),
          };
        },
        busy: () => false,
        interrupt: vi.fn().mockResolvedValue(undefined),
        cancel: vi.fn().mockResolvedValue(undefined),
      };
    });
    const release: (() => void)[] = [];
    let page = 1;
    let owner: AbortSignal | undefined;
    try {
      release.push(
        classroomCommands.register("canvas.snapshot", "@internal", () => ({
          text: `页面 ${page}`,
          page,
          image: `data:image/png;base64,page${page}`,
        })),
      );
      const execute = classroomCommands.execute.bind(classroomCommands);
      vi.spyOn(classroomCommands, "execute").mockImplementation(
        async (command) => {
          if (command.name !== "files.open") {
            return execute(command);
          }
          owner = command.args?.signal as AbortSignal;
          classroomCommands.invalidate(owner);
          release.push(
            classroomCommands.context("document", () => ({
              id: "physics",
              name: "Physics.pptx",
              page,
              ink: [],
              selection: [],
              text: "",
              viewport: { left: 0, top: 0, scroll: 0 },
            })),
          );
          release.push(
            classroomCommands.register("document.next", "Turn", (next) => {
              page = 2;
              classroomCommands.touch(next.signal as AbortSignal);
              classroomCommands.changed("document");
              return { page };
            }),
          );
          return { page };
        },
      );
      await act(async () => {
        await classroomCommands.execute({ name: "voice.toggle" });
      });
      act(() => deliver("打开课件 Physics.pptx，然后翻到第二页并查看内容"));
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(4), {
        timeout: 2000,
      });
      expect(owner?.aborted).toBe(false);
      expect(page).toBe(2);
      expect(JSON.stringify(chat.mock.calls[3][0])).toContain("base64,page2");
    } finally {
      view.unmount();
      release.forEach((stop) => stop());
    }
  });

  it.each(["match", "handwritten", "text"] as const)(
    "writes the one-call screenshot answer as editable %s text without OCR or glyph conversion",
    async (style) => {
      selectText("牛顿第二定律是什么？");
      const original = scene[0];
      saveSettings({ ...currentSettings(), answerStyle: style }, false);
      const capture = vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: scene,
        text: "",
        image: "data:image/png;base64,selection" as DataURL,
      });
      const read = vi.spyOn(ocr, "recognizeHandwriting");
      const chat = vi.spyOn(ai, "chat").mockResolvedValue(
        JSON.stringify({
          question: "牛顿第二定律是什么？",
          answer: "F=ma，力等于质量乘以加速度。",
        }),
      );
      const generate = vi.spyOn(images, "generateImage");
      render(<SelectionActions api={api} />);
      askSelection();
      await waitFor(() => expect(scene).toHaveLength(2));
      const answer = scene.find((element) => element.id !== original.id)!;
      expect(answer).toMatchObject({
        type: "text",
        text: "F=ma，力等于质量乘以加速度。",
        strokeColor: original.strokeColor,
      });
      expect(answer.type === "text" && answer.fontFamily).toBe(
        style === "handwritten"
          ? FONT_FAMILY.Excalifont
          : style === "text"
          ? FONT_FAMILY.Helvetica
          : original.type === "text"
          ? original.fontFamily
          : FONT_FAMILY.Excalifont,
      );
      expect(scene).toContain(original);
      expect(capture).toHaveBeenCalledTimes(1);
      expect(chat).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(chat.mock.calls[0][0])).toContain(
        "data:image/png;base64,selection",
      );
      expect(read).not.toHaveBeenCalled();
      expect(generate).not.toHaveBeenCalled();
      expect(api.addFiles).not.toHaveBeenCalled();
    },
  );
  it.each(["freedraw", "image"] as const)(
    "answers %s selections through the same screenshot path when local recognition is selected",
    async (type) => {
      const source = API.createElement({
        type,
        x: 100,
        y: 100,
        width: 120,
        height: 120,
      });
      scene = [source];
      selected = { [source.id]: true };
      saveSettings({ ...currentSettings() }, false);
      vi.spyOn(ai, "boardContext").mockResolvedValue({
        elements: scene,
        text: "",
        image: "data:image/png;base64,mixed" as DataURL,
      });
      const read = vi.spyOn(ocr, "recognizeHandwriting");
      const chat = vi
        .spyOn(ai, "chat")
        .mockResolvedValue(JSON.stringify({ question: "1+1", answer: "2" }));
      render(<SelectionActions api={api} />);
      askSelection();
      await waitFor(() => expect(scene).toHaveLength(2));
      expect(scene[1]).toMatchObject({ type: "text", text: "2" });
      expect(chat).toHaveBeenCalledTimes(1);
      expect(read).not.toHaveBeenCalled();
    },
  );
  it("rejects transcription echoed as a handwritten answer", async () => {
    selectText("牛顿第二定律是什么？");
    vi.spyOn(ai, "boardContext").mockResolvedValue({
      elements: scene,
      text: "",
      image: "data:image/png;base64,question" as DataURL,
    });
    const reply = vi.spyOn(ai, "chat").mockResolvedValue(
      JSON.stringify({
        question: "牛顿第二定律是什么？",
        answer: "牛顿第二定律是什么",
      }),
    );
    render(<SelectionActions api={api} />);
    askSelection();
    expect(
      await screen.findByText(
        t("fcboard.no_content_recognized_select_the_area_again"),
      ),
    ).toBeVisible();
    expect(reply).toHaveBeenCalledTimes(1);
    expect(scene).toHaveLength(1);
  });

  it("delivers a late screenshot answer after its source is erased", async () => {
    selectText("1+1？");
    vi.spyOn(ai, "boardContext").mockResolvedValue({
      elements: scene,
      text: "",
      image: "data:image/png;base64,selection" as DataURL,
    });
    let finish!: (text: string) => void;
    const chat = vi.spyOn(ai, "chat").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    render(<SelectionActions api={api} />);
    askSelection();
    await waitFor(() => expect(finish).toBeDefined());
    act(() => {
      scene = [];
      selected = {};
      change.forEach((listener) => listener());
    });
    expect(chat.mock.calls[0][1]?.aborted).toBe(false);
    await act(async () =>
      finish(JSON.stringify({ question: "1+1", answer: "2" })),
    );
    expect(scene).toContainEqual(
      expect.objectContaining({ type: "text", text: "2" }),
    );
    expect(api.addFiles).not.toHaveBeenCalled();
  });
  it("shows AI, handwriting, real-time speech and read-aloud options on one page", async () => {
    render(<Classroom api={api} />);
    await act(() => classroomCommands.execute({ name: "board.settings" }));
    fireEvent.click(screen.getByText(t("fcboard.ai_and_speech_settings")));
    expect(screen.getByLabelText(t("fcboard.api_key"))).toBeVisible();
    expect(
      screen.getByRole("combobox", { name: t("fcboard.math_recognition") }),
    ).toBeVisible();
    expect(
      screen.getByRole("combobox", {
        name: t("fcboard.realtime_voice_service"),
      }),
    ).toBeVisible();
    expect(screen.getByText(t("fcboard.narration_service"))).toBeVisible();
    expect(
      screen.getByRole("switch", { name: t("fcboard.narration_service") }),
    ).toBeEnabled();
    expect(screen.queryByText(t("fcboard.install_system_tts"))).toBeNull();
  });
  it("keeps read-aloud off without an engine and selects the first installed one by default", async () => {
    const getVoices = vi.fn().mockReturnValue([]);
    vi.stubGlobal("speechSynthesis", { getVoices });
    try {
      render(<Classroom api={api} />);
      await act(() => classroomCommands.execute({ name: "board.settings" }));
      fireEvent.click(screen.getByText(t("fcboard.ai_and_speech_settings")));
      const toggle = screen.getByRole("switch", {
        name: t("fcboard.narration_service"),
      });
      expect(toggle).not.toBeChecked();
      fireEvent.click(toggle);
      await screen.findByText(t("fcboard.install_system_tts"));
      expect(toggle).not.toBeChecked();
      getVoices.mockReturnValue([
        { voiceURI: "first-engine", name: "First" },
        { voiceURI: "second-engine", name: "Second" },
      ]);
      fireEvent.click(toggle);
      const engines = await screen.findByRole("combobox", {
        name: t("fcboard.system_tts_engines"),
      });
      expect(engines).toHaveTextContent("First");
      fireEvent.mouseDown(engines);
      fireEvent.click(await screen.findByRole("option", { name: "Second" }));
      expect(currentSettings()).toMatchObject({
        speech: "system",
        narrationEnabled: true,
        narrationEngine: "second-engine",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("keeps the Android Sherpa selection while configuring a custom read-aloud service", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    nativeVoice.voiceWakeStatus.mockResolvedValue({ enabled: false });
    nativeVoice.voiceCaptureOwner.mockResolvedValue(undefined);
    nativeVoice.addListener.mockResolvedValue({
      remove: () => Promise.resolve(),
    });
    vi.stubGlobal("speechSynthesis", { getVoices: vi.fn(() => []) });
    saveSettings(
      { ...currentSettings(), speech: "local", speechKey: "cloud-key" },
      false,
    );
    try {
      render(<Classroom api={api} />);
      await act(() => classroomCommands.execute({ name: "board.settings" }));
      fireEvent.click(screen.getByText(t("fcboard.ai_and_speech_settings")));
      const speech = screen.getByRole("combobox", {
        name: t("fcboard.realtime_voice_service"),
      });
      expect(speech).toHaveTextContent(
        t("fcboard.built_in_offline_chinese_speech_android"),
      );
      fireEvent.mouseDown(speech);
      expect(
        await screen.findByRole("option", {
          name: t("fcboard.android_browser_speech_recognition"),
        }),
      ).toBeVisible();
      fireEvent.click(
        screen.getByRole("option", {
          name: t("fcboard.built_in_offline_chinese_speech_android"),
        }),
      );
      expect(screen.queryByLabelText(t("fcboard.speech_api_key"))).toBeNull();
      fireEvent.mouseDown(
        screen.getByRole("combobox", { name: t("fcboard.narration_provider") }),
      );
      fireEvent.click(
        await screen.findByRole("option", {
          name: t("fcboard.custom_narration"),
        }),
      );
      const toggle = screen.getByRole("switch", {
        name: t("fcboard.narration_service"),
      });
      fireEvent.click(toggle);
      await screen.findByText(t("fcboard.configure_custom_narration"));
      expect(toggle).not.toBeChecked();
      for (const [label, value] of [
        ["narration_endpoint", "https://tts.example.test/v1/audio/speech"],
        ["narration_model", "IndexTTS"],
        ["narration_voice_id", "file://classroom"],
        ["narration_api_key", "narration-key"],
      ] as const) {
        fireEvent.change(screen.getByLabelText(t(`fcboard.${label}`)), {
          target: { value },
        });
      }
      fireEvent.click(toggle);
      expect(toggle).toBeChecked();
      expect(currentSettings()).toMatchObject({
        speech: "local",
        speechKey: "cloud-key",
        narrationEnabled: true,
        narrationProvider: "custom",
        narrationModel: "IndexTTS",
        narrationKey: "narration-key",
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it.each([false, true])(
    "runs two circled requests independently, including erasing just the first source: %s",
    async (eraseFirst) => {
      const first = API.createElement({
        type: "text",
        text: "first",
        x: 80,
        y: 100,
        strokeColor: "#cc0000",
      });
      const second = API.createElement({
        type: "text",
        text: "second",
        x: 700,
        y: 100,
        strokeColor: "#0000cc",
      });
      scene = [first, second];
      selected = { [first.id]: true };
      vi.spyOn(ai, "boardContext").mockImplementation(
        async (_api, _whole, elements) => ({
          elements: elements || [],
          text: "",
          image: `data:image/png;base64,${elements?.[0].id}` as DataURL,
        }),
      );
      const finish: ((text: string) => void)[] = [];
      const chat = vi
        .spyOn(ai, "chat")
        .mockImplementation(
          () => new Promise((resolve) => finish.push(resolve)),
        );
      render(<SelectionActions api={api} />);
      askSelection();
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
      act(() => {
        selected = { [second.id]: true };
        change.forEach((listener) => listener());
      });
      askSelection();
      await waitFor(() => expect(chat).toHaveBeenCalledTimes(2));
      expect(chat.mock.calls[0][1]?.aborted).toBe(false);
      expect(chat.mock.calls[1][1]?.aborted).toBe(false);
      if (eraseFirst) {
        act(() => {
          scene = scene.filter((element) => element.id !== first.id);
          change.forEach((listener) => listener());
        });
      }
      expect(chat.mock.calls[0][1]?.aborted).toBe(false);
      expect(chat.mock.calls[1][1]?.aborted).toBe(false);
      await act(async () =>
        finish[1](
          JSON.stringify({ question: "second", answer: "second answer" }),
        ),
      );
      expect(
        scene.some(
          (element) =>
            element.type === "text" &&
            element.text === "second answer" &&
            element.strokeColor === second.strokeColor,
        ),
      ).toBe(true);
      await act(async () =>
        finish[0](
          JSON.stringify({ question: "first", answer: "first answer" }),
        ),
      );
      expect(
        scene.some(
          (element) =>
            element.type === "text" &&
            element.text === "first answer" &&
            element.strokeColor === first.strokeColor,
        ),
      ).toBe(true);
    },
  );
});
