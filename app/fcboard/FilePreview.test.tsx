import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { getDefaultAppState } from "@fcboard/fcboard/appState";
import { defaultLang, languages, setLanguage, t } from "@fcboard/fcboard/i18n";
import { factoryBrushWidths } from "@fcboard/element/factoryBrush";

import { Fonts } from "@fcboard/fcboard/fonts";

import type {
  AppState,
  DataURL,
  FcboardImperativeAPI,
} from "@fcboard/fcboard/types";

import { ToolWindows } from "./FloatingToolWindows";

import { defaults, saveSettings } from "./settings";

import { render } from "./test/render";
import { FilePreview } from "./FilePreview";
import { MindMapControls } from "./MindMapControls";
import { MagicCandidates } from "./MagicCandidates";
import { classroomCommands } from "./commands";
import { documentSharing } from "./documentSharing";
import { documentInkElement } from "./documentInk";
import {
  documentSourceSignature,
  documentStrokeBounds,
  loadInk,
} from "./documents";
import * as documentReader from "./documentReader";
import * as documentTools from "./documents";
import * as ocr from "./ocr";
import * as ai from "./ai";
import * as digitalInk from "./digitalInk";
import { languageStudy } from "./test/language";
import { LanguagePanel, readLanguageCard } from "./LanguagePanel";
import { Calculator } from "./Calculator";
import { registerCanvasCommands } from "./canvasCommands";
import { SelectionActions } from "./SelectionActions";
import { drawPlot } from "./boardPlot";
import { defaultPlot } from "./math";
import * as functionDrawing from "./functionVisualization";
import * as imageGeneration from "./imageGeneration";
import { registerLanguageCommands } from "./languageCommands";
import { animateSolid } from "./solidAnimation";
import { updateQuestionAnswer } from "./questionAnswer";
import { readWidgets, renderWidget, widgetDefaults } from "./widgets";
import { interactiveResource } from "./test/interactiveResource";
import { LessonCanvas, validateLesson } from "./lesson";
import {
  insertionDefaults,
  renderInsertion,
  readInsertions,
  configureInsertion,
  changeTableTrack,
} from "./insertObjects";
import {
  documentWritingParts,
  insertionWritingTargets,
} from "./insertionWriting";

import type { InkStroke } from "./documents";

vi.mock("./documents", async (original) => ({
  ...(await original<typeof import("./documents")>()),
  documentKey: vi.fn().mockResolvedValue("document-key"),
  loadInk: vi.fn().mockResolvedValue({}),
  saveInk: vi.fn().mockResolvedValue(undefined),
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(documentTools.documentKey).mockResolvedValue("document-key");
  vi.mocked(loadInk).mockResolvedValue({});
  vi.mocked(documentTools.saveInk).mockResolvedValue(undefined);
});

const setup = async (
  mode?: AppState["currentItemInkAssist"],
  preferences: Partial<AppState> = {},
  pageCount = 1,
  document?: { name: string; reader: Partial<documentReader.DocumentReader> },
) => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:document");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 1000,
    bottom: 600,
    width: 1000,
    height: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  let state: AppState = {
    ...getDefaultAppState(),
    width: 1000,
    height: 600,
    offsetLeft: 0,
    offsetTop: 0,
    currentItemInkAssist: mode,
    ...preferences,
  };
  const listeners = new Set<(elements: [], state: AppState) => void>();
  const update = vi.fn(({ appState }: { appState?: Partial<AppState> }) => {
    state = { ...state, ...appState };
    listeners.forEach((notify) => notify([], state));
  });
  const api = {
    getAppState: () => state,
    getSceneElements: () => [],
    updateScene: update,
    onChange: (notify: (elements: [], state: AppState) => void) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
  } as unknown as FcboardImperativeAPI;
  vi.spyOn(documentReader, "openDocumentReader").mockImplementation(
    async () => ({
      pages: Array.from({ length: pageCount }, (_, index) => ({
        index,
        name: String(index + 1),
      })),
      showThumbnails: false,
      render: async () => ({
        ratio: 1000 / 600,
        text: "",
        image: new Blob(["image"]),
      }),
      close() {},
      ...document?.reader,
    }),
  );
  const file = new File(["image"], document?.name ?? "slide.pptx");
  const view = render(
    <div className="fc-tool-window">
      <FilePreview api={api} file={file} onClose={() => {}} />
    </div>,
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: t("fcboard.toggle_annotations") }),
    ).toBeEnabled(),
  );
  const svg = screen.getByLabelText(t("fcboard.document_annotations"));
  const captures = new Set<number>();
  Object.assign(svg, {
    setPointerCapture: (id: number) => captures.add(id),
    hasPointerCapture: (id: number) => captures.has(id),
    releasePointerCapture: (id: number) => captures.delete(id),
  });
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 1000,
    bottom: 600,
    width: 1000,
    height: 600,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.toggle_annotations") }),
  );
  const configured = mode ?? preferences.currentItemPenMode;
  if (configured) {
    await act(async () => {
      await classroomCommands.execute({
        name: "document.style",
        args: { pen: configured },
      });
    });
  }
  const pointer = (
    type: string,
    x: number,
    y: number,
    extra: Record<string, unknown> = {},
  ) =>
    fireEvent(
      svg,
      Object.assign(new Event(type, { bubbles: true }), {
        isPrimary: true,
        pointerId: 1,
        pointerType: "pen",
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        pressure: 0.6,
        width: 1,
        height: 1,
        clientX: x,
        clientY: y,
        ...extra,
      }),
    );
  const draw = () => {
    pointer("pointerdown", 100, 100);
    pointer("pointermove", 180, 140, {
      getCoalescedEvents: () => [
        { clientX: 120, clientY: 110, pressure: 0.2 },
        { clientX: 150, clientY: 120, pressure: 0.8 },
      ],
    });
    pointer("pointerup", 200, 140);
  };
  return { ...view, api, update, svg, pointer, draw };
};

it("returns actual rendered courseware page changes and reports both boundaries", async () => {
  const { unmount } = await setup(undefined, {}, 2);
  try {
    await expect(
      classroomCommands.execute({ name: "document.previous" }),
    ).resolves.toEqual({ changed: false, page: 1, boundary: "first" });
    await act(async () => {
      await expect(
        classroomCommands.execute({ name: "document.next" }),
      ).resolves.toEqual({ changed: true, page: 2 });
    });
    await expect(
      classroomCommands.execute({ name: "document.next" }),
    ).resolves.toEqual({ changed: false, page: 2, boundary: "last" });
    await act(async () => {
      await expect(
        classroomCommands.execute({ name: "document.previous" }),
      ).resolves.toEqual({ changed: true, page: 1 });
    });
  } finally {
    unmount();
  }
});

it("exposes live original-document ink, applies peer text through the actual editor, follows host navigation and saves the received content", async () => {
  const { pointer, svg, unmount } = await setup();
  try {
    pointer("pointerdown", 100, 100);
    pointer("pointermove", 160, 130);
    await waitFor(() =>
      expect(documentSharing.current()?.ink[0]?.points.length).toBeGreaterThan(
        1,
      ),
    );
    const live = documentSharing.current()!;
    expect(live.file.name).toBe("slide.pptx");
    expect(live.draft).toBe(live.ink[0].id);
    expect(live.ink[0].points.length).toBeGreaterThan(1);
    pointer("pointerup", 160, 130);
    act(() =>
      documentSharing.current()!.apply(
        [
          ...documentSharing.current()!.ink,
          {
            id: "peer-title",
            points: [[300, 200]],
            color: "#ee2222",
            width: 2,
            text: "扫码端更正的标题",
            fontSize: 24,
          },
        ],
        true,
      ),
    );
    expect(svg).toHaveTextContent("扫码端更正的标题");
    act(() => documentSharing.follow(true));
    await expect(
      classroomCommands.execute({ name: "document.next" }),
    ).rejects.toThrow(t("fcboard.syncing_live"));
    act(() => documentSharing.follow(false));
    await act(async () => {
      await classroomCommands.execute({
        name: "document.close",
        args: { next: false },
      });
    });
    expect(documentTools.saveInk).toHaveBeenCalledWith(
      "document-key",
      expect.objectContaining({
        0: expect.arrayContaining([
          expect.objectContaining({
            id: "peer-title",
            text: "扫码端更正的标题",
          }),
        ]),
      }),
    );
  } finally {
    documentSharing.follow(false);
    unmount();
  }
  expect(documentSharing.current()).toBeUndefined();
});

it("includes the visible live document stroke in snapshots without committing it before lift", async () => {
  const snapshot = vi
    .spyOn(documentTools, "inkSnapshot")
    .mockResolvedValue(
      "data:image/png;base64,AA==" as Awaited<
        ReturnType<typeof documentTools.inkSnapshot>
      >,
    );
  const { pointer } = await setup(undefined, { whiteboardPressure: true });
  pointer("pointerdown", 100, 100, { pressure: 0.2 });
  pointer("pointermove", 180, 140, { pressure: 0.8 });
  const textOnly = (await classroomCommands.execute({
    name: "document.snapshot",
    args: { capture: false },
  })) as { ink: import("./documents").InkStroke[]; image?: string };
  expect(textOnly.image).toBeUndefined();
  expect(textOnly.ink).toHaveLength(1);
  expect(snapshot).not.toHaveBeenCalled();
  const result = (await classroomCommands.execute({
    name: "document.snapshot",
  })) as { ink: import("./documents").InkStroke[] };
  expect(result.ink).toHaveLength(1);
  expect(result.ink[0].points).toEqual([
    [100, 100],
    [180, 140],
  ]);
  expect(result.ink[0].pressures).toEqual([0.2, 0.8]);
  expect(snapshot.mock.calls[0][0]).toEqual(result.ink);
  expect(currentInk()).toEqual([]);
  pointer("pointercancel", 180, 140);
  expect(currentInk()).toEqual([]);
});

it("applies assistant configuration to the next visible courseware stroke and exposes its actual settings", async () => {
  const { api, draw, unmount } = await setup(undefined, {
    currentItemPenMode: "brush",
  });
  const stop = registerCanvasCommands(api);
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "canvas.configure",
        args: {
          brushVariation: 7,
          palmEraser: false,
          palmThreshold: 44,
          eraserSize: 80,
        },
      });
    });
    draw();
    const document = classroomCommands.read("document") as {
      ink: import("./documents").InkStroke[];
    };
    expect(document.ink).toHaveLength(1);
    expect(document.ink[0].fcInk).toMatchObject({ pen: "brush", variation: 7 });
    expect(
      await classroomCommands.execute({ name: "canvas.inspect" }),
    ).toMatchObject({
      configuration: {
        pen: { brushVariation: 7 },
        eraser: { palm: false, palmThreshold: 44, size: 80 },
        background: { available: false },
      },
    });
  } finally {
    stop();
    unmount();
  }
});

it("chooses a local magic emoji after AI failure on the visible courseware page and undoes the replacement once", async () => {
  vi.spyOn(digitalInk, "recognizeEmojiInk").mockResolvedValue(["😊", "🙂"]);
  saveSettings({ ...defaults, apiKey: "", imageModel: "" }, false);
  const { api, draw, svg, unmount } = await setup("magic");
  const host = render(<MagicCandidates />);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    draw();
    const source = currentInk();
    await act(async () => vi.advanceTimersByTimeAsync(1700));
    expect(currentInk()).toEqual(source);
    fireEvent.click(screen.getByRole("button", { name: "😊" }));
    fireEvent.click(screen.getByRole("button", { name: t("buttons.confirm") }));
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(currentInk()).toHaveLength(1);
    expect(currentInk()[0]).toMatchObject({ text: "😊", originalText: "😊" });
    expect(svg.textContent).toContain("😊");
    expect(api.updateScene).not.toHaveBeenCalled();
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(currentInk()).toEqual(source);
  } finally {
    host.unmount();
    unmount();
  }
});

it("translates courseware ink on the visible page, opens and hides its card, and undoes the whole conversion", async () => {
  saveSettings(
    { ...defaults, apiKey: "test-only", translationProvider: "cloud" },
    false,
  );
  await setLanguage(languages.find((language) => language.code === "zh-CN")!);
  vi.spyOn(ocr, "recognizeHandwriting").mockResolvedValue(languageStudy.term);
  const chat = vi
    .spyOn(ai, "chat")
    .mockResolvedValueOnce(languageStudy.translation)
    .mockResolvedValue(JSON.stringify(languageStudy));
  vi.spyOn(documentTools, "inkSnapshot").mockResolvedValue(
    "data:image/png;base64,document" as DataURL,
  );
  vi.spyOn(ai, "cropImage").mockResolvedValue("data:image/png;base64,word");
  const { api, draw, svg, unmount } = await setup("language");
  const stopTranslate = registerLanguageCommands(api);
  const panel = render(<LanguagePanel api={api} />);
  const read = () =>
    (
      classroomCommands.read("document") as {
        ink: import("./documents").InkStroke[];
      }
    ).ink;
  try {
    draw();
    const source = read()[0];
    await waitFor(
      () =>
        expect(read().find((stroke) => stroke.text)?.originalText).toBe(
          languageStudy.translation,
        ),
      { timeout: 3500 },
    );
    const original = read().find((stroke) => stroke.id === source.id)!;
    expect(original.points).toEqual(source.points);
    const translation = read().find((stroke) => stroke.text)!;
    expect(translation.points[0][1]).toBeGreaterThan(
      documentStrokeBounds(source).bottom,
    );
    expect(translation.fontSize).toBeLessThanOrEqual(40);
    expect(api.getSceneElements()).toHaveLength(0);
    expect(readLanguageCard(api, source.id)?.sourceIds).toEqual([source.id]);
    fireEvent.doubleClick(svg.querySelector(`[data-language="${source.id}"]`)!);
    await screen.findByRole("dialog", { name: t("fcboard.language_study") });
    await screen.findByRole("tab", { name: t("fcboard.language_study") });
    expect(chat).toHaveBeenCalledTimes(2);
    fireEvent.doubleClick(screen.getByRole("dialog"));
    expect(
      screen.queryByRole("dialog", { name: t("fcboard.language_study") }),
    ).toBeNull();
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read()).toEqual([source]);
    expect(readLanguageCard(api, source.id)).toBeUndefined();
    await act(async () => {
      await classroomCommands.execute({ name: "document.redo" });
    });
    expect(readLanguageCard(api, source.id)?.sourceIds).toEqual([source.id]);
  } finally {
    panel.unmount();
    stopTranslate();
    unmount();
    await setLanguage(defaultLang);
  }
});

it.each(["mindmap", "fourline"] as const)(
  "types text-pen handwriting into the visible %s with atomic undo and redo",
  async (kind) => {
    const recognize = vi
      .spyOn(ocr, "recognizeHandwriting")
      .mockResolvedValue("Hello");
    const { api, pointer, update } = await setup("text");
    await act(async () => {
      await renderInsertion(api, insertionDefaults(kind, { x: 60, y: 60 }));
    });
    const read = () =>
      (
        classroomCommands.read("document") as {
          ink: import("./documents").InkStroke[];
        }
      ).ink;
    const target = insertionWritingTargets(documentWritingParts(read()))[0];
    const before = read().map((stroke) => stroke.id);
    pointer("pointerdown", target.x + 12, target.y + 12);
    pointer("pointermove", target.x + 32, target.y + 24);
    pointer("pointerup", target.x + 48, target.y + 28);
    const written = read().find((stroke) => !before.includes(stroke.id))!.id;
    await waitFor(
      () => expect(read().some((stroke) => stroke.text === "Hello")).toBe(true),
      { timeout: 2000 },
    );
    expect(recognize.mock.calls[0][5]).toHaveLength(1);
    expect(recognize.mock.calls[0][6]).toBeUndefined();
    expect(read().some((stroke) => stroke.id === written)).toBe(false);
    expect(
      readInsertions(api)[0][kind === "fourline" ? "text" : "outline"],
    ).toContain("Hello");
    expect(update).not.toHaveBeenCalled();
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read().some((stroke) => stroke.id === written)).toBe(true);
    expect(read().some((stroke) => stroke.text === "Hello")).toBe(false);
    await act(async () => {
      await classroomCommands.execute({ name: "document.redo" });
    });
    expect(read().some((stroke) => stroke.text === "Hello")).toBe(true);
    expect(read().some((stroke) => stroke.id === written)).toBe(false);
  },
);

it("grows and shrinks visible table cells with handwriting and erasure in their respective undo entries", async () => {
  const { api, pointer, update } = await setup(undefined, { eraserSize: 180 });
  const recognize = vi.spyOn(ocr, "recognizeHandwriting");
  await act(async () => {
    await renderInsertion(api, insertionDefaults("table", { x: 100, y: 100 }));
  });
  pointer("pointerdown", 205, 145);
  pointer("pointermove", 300, 190);
  expect(readInsertions(api)[0].columnWidths).toEqual([220, 120, 120]);
  expect(readInsertions(api)[0].rowHeights).toEqual([110, 60, 60]);
  expect(currentInk().some((stroke) => stroke.fcInk)).toBe(false);
  pointer("pointerup", 310, 200);
  const source = currentInk().find(
    (stroke) => stroke.insertion?.inkCell === 0,
  )!;
  expect(source.points).toEqual([
    [205, 145],
    [300, 190],
    [310, 200],
  ]);
  expect(readInsertions(api)[0].columnWidths).toEqual([230, 120, 120]);
  expect(readInsertions(api)[0].rowHeights).toEqual([120, 60, 60]);
  expect(recognize).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(currentInk().some((stroke) => stroke.id === source.id)).toBe(false);
  expect(readInsertions(api)[0].width).toBe(360);
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  expect(
    currentInk().find((stroke) => stroke.id === source.id)?.points,
  ).toEqual(source.points);
  expect(readInsertions(api)[0].width).toBe(470);
  await act(async () => {
    await classroomCommands.execute({
      name: "document.tool",
      args: { tool: "eraser" },
    });
  });
  pointer("pointerdown", 255, 170);
  pointer("pointerup", 255, 170);
  expect(currentInk().some((stroke) => stroke.id === source.id)).toBe(false);
  expect(readInsertions(api)[0]).toMatchObject({ width: 360, height: 180 });
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(currentInk().some((stroke) => stroke.id === source.id)).toBe(true);
  expect(readInsertions(api)[0]).toMatchObject({ width: 470, height: 240 });
});

it.each(["pointercancel", "lostpointercapture", "blur"])(
  "restores courseware table previews on %s without adding a writing undo entry",
  async (event) => {
    const { api, pointer } = await setup();
    await act(async () => {
      await renderInsertion(
        api,
        insertionDefaults("table", { x: 100, y: 100 }),
      );
    });
    const original = currentInk();
    pointer("pointerdown", 205, 145);
    pointer("pointermove", 310, 200);
    expect(readInsertions(api)[0].width).toBe(470);
    if (event === "blur") {
      fireEvent.blur(window);
    } else {
      pointer(event, 310, 200);
    }
    expect(currentInk()).toEqual(original);
    pointer("pointerup", 310, 200);
    expect(currentInk()).toEqual(original);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(currentInk()).toHaveLength(0);
  },
);

it("saves committed courseware geometry during a long stroke, then saves the completed expansion", async () => {
  vi.useFakeTimers();
  const { api, pointer } = await setup();
  await act(async () => {
    await renderInsertion(api, insertionDefaults("table", { x: 100, y: 100 }));
  });
  const original = currentInk();
  vi.mocked(documentTools.saveInk).mockClear();
  pointer("pointerdown", 205, 145);
  pointer("pointermove", 310, 200);
  expect(readInsertions(api)[0].width).toBe(470);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1001);
  });
  expect(documentTools.saveInk).toHaveBeenLastCalledWith("document-key", {
    0: original,
  });
  pointer("pointerup", 310, 200);
  const completed = currentInk();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1001);
  });
  expect(documentTools.saveInk).toHaveBeenLastCalledWith("document-key", {
    0: completed,
  });
  expect(completed.some((stroke) => stroke.insertion?.inkCell === 0)).toBe(
    true,
  );
});

it("rolls back live table growth before a growing contact becomes an object eraser", async () => {
  const { api, pointer } = await setup(undefined, { eraserMode: "object" });
  await act(async () => {
    await renderInsertion(api, insertionDefaults("table", { x: 100, y: 100 }));
  });
  const original = currentInk();
  pointer("pointerdown", 205, 145, { pointerType: "touch" });
  pointer("pointermove", 310, 200, { pointerType: "touch" });
  expect(readInsertions(api)[0].width).toBe(470);
  pointer("pointermove", 130, 125, {
    pointerType: "touch",
    width: 70,
    height: 80,
  });
  expect(currentInk()).toHaveLength(0);
  pointer("pointerup", 130, 125, {
    pointerType: "touch",
    width: 70,
    height: 80,
  });
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(currentInk()).toEqual(original);
});

it("adds and removes courseware end tracks without losing cell writing, and preserves the whole change in undo", async () => {
  const { api, pointer } = await setup();
  await act(async () => {
    await renderInsertion(
      api,
      configureInsertion(insertionDefaults("table", { x: 100, y: 100 }), {
        cells: ["", "", "", "", "", "", "", "", "last"],
      }),
    );
  });
  pointer("pointerdown", 365, 245);
  pointer("pointerup", 385, 255);
  const original = currentInk();
  const raw = original.find((stroke) => stroke.insertion?.inkCell === 8)!;
  await act(async () => {
    await renderInsertion(
      api,
      changeTableTrack(readInsertions(api)[0], "column.remove"),
      true,
      { exact: true },
    );
  });
  expect(readInsertions(api)[0]).toMatchObject({ columns: 2, width: 240 });
  expect(currentInk().find((stroke) => stroke.id === raw.id)?.points).toEqual(
    raw.points,
  );
  expect(
    currentInk().find((stroke) => stroke.id === raw.id)?.insertion,
  ).toBeUndefined();
  expect(currentInk().filter((stroke) => stroke.text === "last")).toHaveLength(
    1,
  );
  expect(
    currentInk().find((stroke) => stroke.text === "last")?.insertion,
  ).toBeUndefined();
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(currentInk()).toEqual(original);
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  await act(async () => {
    await renderInsertion(
      api,
      changeTableTrack(readInsertions(api)[0], "row.add"),
      true,
      { exact: true },
    );
  });
  expect(readInsertions(api)[0]).toMatchObject({ rows: 4, height: 240 });
  expect(currentInk().find((stroke) => stroke.id === raw.id)?.points).toEqual(
    raw.points,
  );
  expect(new Set(currentInk().map((stroke) => stroke.id)).size).toBe(
    currentInk().length,
  );
});

it("keeps courseware tables and their handwriting fixed when a selected corner is dragged", async () => {
  const { api, pointer } = await setup();
  await act(async () => {
    await renderInsertion(api, insertionDefaults("table", { x: 100, y: 100 }));
  });
  pointer("pointerdown", 125, 125);
  pointer("pointerup", 145, 135);
  await act(async () => {
    await classroomCommands.execute({
      name: "document.tool",
      args: { tool: "selection" },
    });
  });
  pointer("pointerdown", 80, 80);
  pointer("pointermove", 480, 80);
  pointer("pointermove", 480, 300);
  pointer("pointerup", 80, 300);
  const before = currentInk();
  const region = (classroomCommands.read("document") as { region: number[][] })
    .region;
  pointer("pointerdown", 480, 300);
  pointer("pointermove", 580, 400);
  pointer("pointerup", 580, 400);
  expect(currentInk()).toEqual(before);
  expect(
    (classroomCommands.read("document") as { region: number[][] }).region,
  ).toEqual(region);
  expect(screen.getByText(t("fcboard.table_zoom_instructions"))).toBeVisible();
  pointer("pointerdown", 125, 125);
  pointer("pointerup", 165, 155);
  const moved = currentInk().find((stroke) => stroke.insertion?.inkCell === 0)!;
  expect(moved.points[0]).toEqual([165, 155]);
  expect(readInsertions(api)[0].position).toEqual({ x: 140, y: 130 });
  await act(async () => {
    await renderInsertion(
      api,
      changeTableTrack(readInsertions(api)[0], "row.add"),
      true,
      { exact: true },
    );
  });
  expect(readInsertions(api)[0]).toMatchObject({
    rows: 4,
    height: 240,
    position: { x: 140, y: 130 },
  });
  expect(currentInk().find((stroke) => stroke.id === moved.id)?.points).toEqual(
    moved.points,
  );
  const expanded = (
    classroomCommands.read("document") as { region: number[][] }
  ).region;
  expect(expanded[2]).toEqual([520, 390]);
});

it("selects and drags one courseware mind-map node, undoes once, then keeps ordinary pen strokes there", async () => {
  const { api, pointer, update } = await setup();
  await act(async () => {
    await renderInsertion(
      api,
      insertionDefaults("mindmap", { x: 100, y: 100 }),
    );
  });
  const controls = render(
    <>
      <MindMapControls api={api} />
      <MagicCandidates />
    </>,
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const targets = () =>
    insertionWritingTargets(documentWritingParts(currentInk()));
  const before = targets();
  const selected = before[1];
  expect((classroomCommands.read("document") as { tool: string }).tool).toBe(
    "freedraw",
  );
  const chooseNode = vi.spyOn(classroomCommands, "execute");
  pointer("pointerdown", selected.x + 60, selected.y + 20);
  pointer("pointerup", selected.x + 60, selected.y + 20);
  expect(chooseNode).toHaveBeenCalledWith({
    name: "document.select",
    args: { ids: [] },
  });
  const firstInk = currentInk().find((stroke) => stroke.fcInk)!;
  expect(firstInk.insertion?.inkCell).toBe(1);
  const move = (target: Element | Window, type: string, x: number, y: number) =>
    fireEvent(
      target,
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        pointerId: 50,
        pointerType: "pen",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      }),
    );
  move(
    screen.getByRole("button", { name: t("fcboard.mindmap_move_node") }),
    "pointerdown",
    200,
    200,
  );
  move(window, "pointermove", 250, 230);
  expect(targets()[1]).toMatchObject({
    x: selected.x + 50,
    y: selected.y + 30,
  });
  expect(targets()[2]).toMatchObject({ x: before[2].x, y: before[2].y });
  move(window, "pointerup", 270, 240);
  expect(targets()[1]).toMatchObject({
    x: selected.x + 70,
    y: selected.y + 40,
  });
  expect(
    currentInk().find((stroke) => stroke.id === firstInk.id)?.points[0],
  ).toEqual([firstInk.points[0][0] + 70, firstInk.points[0][1] + 40]);
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(targets()[1]).toMatchObject({ x: selected.x, y: selected.y });
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  const target = targets()[1];
  const recognize = vi.spyOn(ocr, "recognizeHandwriting");
  pointer("pointerdown", target.x + 25, target.y + 20);
  pointer("pointermove", target.x + 45, target.y + 25);
  pointer("pointerup", target.x + 55, target.y + 25);
  await act(async () => vi.advanceTimersByTimeAsync(1600));
  expect(recognize).not.toHaveBeenCalled();
  expect(
    currentInk().filter((stroke) => stroke.insertion?.inkCell === 1),
  ).toHaveLength(2);
  vi.useRealTimers();
  expect(update).not.toHaveBeenCalled();
  await act(async () => {
    await classroomCommands.execute({ name: "mindmap.dismiss" });
  });
  expect(
    screen.queryByRole("button", { name: t("fcboard.mindmap_move_node") }),
  ).toBeNull();
  controls.unmount();
});

it.each(["fourline", "mindmap"] as const)(
  "respects the courseware %s writing boundary and undoes the ink",
  async (kind) => {
    const { api, pointer } = await setup();
    await act(async () => {
      await renderInsertion(api, {
        ...insertionDefaults(kind, { x: 100, y: 100 }),
        width: 96,
        height: 50,
        ...(kind === "mindmap" && { nodeSize: { width: 96, height: 50 } }),
      });
    });
    const targets = () =>
      insertionWritingTargets(documentWritingParts(currentInk()));
    const before = targets()[0];
    pointer("pointerdown", before.x + 20, before.y + 20);
    pointer("pointermove", before.x + before.width - 5, before.y + 26);
    pointer(
      "pointermove",
      before.x + before.width + 12,
      before.y + before.height + 6,
    );
    pointer(
      "pointerup",
      before.x + before.width + 12,
      before.y + before.height + 6,
    );
    const after = targets()[0];
    if (kind === "fourline") {
      expect(after.width).toBe(before.width);
      expect(after.height).toBe(before.height);
      const stroke = currentInk().find((item) => item.fcInk);
      expect(stroke?.points.at(-1)).toEqual([
        before.x + before.width - 5,
        before.y + 26,
      ]);
    } else {
      expect(after.width).toBeGreaterThan(before.width + 12);
      expect(after.height).toBeGreaterThan(before.height + 4);
    }
    expect(
      currentInk().find((stroke) => stroke.fcInk)?.insertion?.inkCell,
    ).toBe(before.index);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(targets()[0]).toMatchObject({
      width: before.width,
      height: before.height,
    });
    expect(currentInk().some((stroke) => stroke.fcInk)).toBe(false);
  },
);

it("does not commit late handwriting into a removed courseware writing surface", async () => {
  let finish!: (text: string) => void;
  const recognize = vi.spyOn(ocr, "recognizeHandwriting").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { api, pointer } = await setup("text");
  await act(async () => {
    await renderInsertion(api, insertionDefaults("fourline", { x: 60, y: 60 }));
  });
  const read = () =>
    (
      classroomCommands.read("document") as {
        ink: import("./documents").InkStroke[];
      }
    ).ink;
  const target = insertionWritingTargets(documentWritingParts(read()))[0];
  const parts = read().map((stroke) => stroke.id);
  pointer("pointerdown", target.x + 12, target.y + 12);
  pointer("pointerup", target.x + 48, target.y + 28);
  await waitFor(() => expect(recognize).toHaveBeenCalledTimes(1), {
    timeout: 2000,
  });
  await act(async () => {
    await classroomCommands.execute({
      name: "document.erase",
      args: { ids: parts },
    });
  });
  await act(async () => finish("Late text"));
  expect(read()).toHaveLength(1);
  expect(read()[0].text).toBeUndefined();
});

it("embeds an interactive lesson on the visible document with one undo and redo", async () => {
  const { api } = await setup();
  let ids: string[] = [];
  await act(async () => {
    ({ ids } = (await classroomCommands.execute({
      name: "document.resource",
      args: { resource: interactiveResource },
    })) as { ids: string[] });
  });
  const frame = screen.getByTitle(interactiveResource.title);
  expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  expect(frame.closest("foreignObject")).toBeTruthy();
  expect(frame.closest("foreignObject")).toHaveStyle({ pointerEvents: "auto" });
  expect(classroomCommands.read("document")).toMatchObject({ tool: "lasso" });
  const current = () =>
    (
      classroomCommands.read("document") as {
        ink: import("./documents").InkStroke[];
      }
    ).ink;
  const bounds = documentStrokeBounds(current()[0]);
  expect(bounds.right).toBeGreaterThan(bounds.left + 100);
  expect(current()[0].id).toBe(ids[0]);
  expect(api.getSceneElements()).toEqual([]);
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(screen.queryByTitle(interactiveResource.title)).toBeNull();
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  expect(screen.getByTitle(interactiveResource.title)).toBeInTheDocument();
  await act(async () => {
    await classroomCommands.execute({
      name: "document.move",
      args: { ids, dx: 10, dy: 20 },
    });
  });
  expect(documentStrokeBounds(current()[0]).left).toBe(bounds.left + 10);
  await act(async () => {
    await classroomCommands.execute({ name: "document.erase", args: { ids } });
  });
  expect(screen.queryByTitle(interactiveResource.title)).toBeNull();
});

it("folds and restores a courseware answer without changing the hidden whiteboard", async () => {
  const { api, draw } = await setup();
  draw();
  const anchor = (
    classroomCommands.read("document") as { ink: { id: string }[] }
  ).ink[0].id;
  await act(async () => {
    await classroomCommands.execute({
      name: "document.strokes",
      args: {
        strokes: [
          [
            [400, 300],
            [420, 320],
          ],
        ],
      },
    });
  });
  const answer = (
    classroomCommands.read("document") as { ink: { id: string }[] }
  ).ink[1];
  await act(async () => {
    await updateQuestionAnswer(api, anchor, [answer.id]);
  });
  await act(async () => {
    await updateQuestionAnswer(api, anchor);
  });
  expect(
    (classroomCommands.read("document") as { ink: { id: string }[] }).ink.map(
      (stroke) => stroke.id,
    ),
  ).toEqual([anchor]);
  await act(async () => {
    await updateQuestionAnswer(api, anchor);
  });
  expect(
    (classroomCommands.read("document") as { ink: unknown[] }).ink[1],
  ).toEqual(answer);
  expect(api.updateScene).not.toHaveBeenCalled();
});

it("commits a question's trajectories to the visible courseware as one undo step", async () => {
  const { api, draw } = await setup();
  draw();
  const before = (
    classroomCommands.read("document") as { ink: { id: string }[] }
  ).ink;
  await act(async () => {
    await classroomCommands.execute({
      name: "document.strokes",
      args: {
        strokes: [
          [
            [400, 300],
            [420, 320],
          ],
          [
            [430, 300],
            [430, 330],
          ],
        ],
      },
    });
  });
  const after = classroomCommands.read("document") as {
    ink: { id: string }[];
    selection: string[];
  };
  expect(after.ink).toHaveLength(before.length + 2);
  expect(after.selection).toEqual(
    after.ink.slice(-2).map((stroke) => stroke.id),
  );
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(
    (classroomCommands.read("document") as { ink: unknown[] }).ink,
  ).toEqual(before);
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  expect(
    (classroomCommands.read("document") as { ink: unknown[] }).ink,
  ).toEqual(after.ink);
  expect(api.updateScene).not.toHaveBeenCalled();
});

it("persists mixed dictated question writing only on courseware and undoes the whole question", async () => {
  const { api } = await setup();
  const current = () =>
    (
      classroomCommands.read("document") as {
        ink: import("./documents").InkStroke[];
      }
    ).ink;
  let ids: string[] = [];
  await act(async () => {
    const result = (await classroomCommands.execute({
      name: "document.strokes",
      args: {
        strokes: [
          [
            [200, 200],
            [230, 230],
          ],
        ],
        text: "牛顿第二定律",
        bounds: { left: 180, top: 180, right: 780, bottom: 380 },
        select: false,
      },
    })) as { ids: string[] };
    ids = result.ids;
  });
  expect(current()).toHaveLength(2);
  const text = current().find((stroke) => stroke.text)!;
  expect(text).toMatchObject({
    originalText: "牛顿第二定律",
    fontFamily: 5,
    generated: true,
  });
  const bounds = documentStrokeBounds(text);
  expect(bounds.left).toBeGreaterThanOrEqual(180);
  expect(bounds.top).toBeGreaterThanOrEqual(230);
  expect(bounds.right).toBeLessThanOrEqual(780);
  expect(bounds.bottom).toBeLessThanOrEqual(380);
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(current()).toHaveLength(0);
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  expect(current().map((stroke) => stroke.id)).toEqual(ids);
  expect(api.updateScene).not.toHaveBeenCalled();
});

it("discards dictated question writing when its courseware closes during font loading", async () => {
  const { api, unmount } = await setup();
  let finish!: () => void;
  const fonts = vi.spyOn(Fonts, "loadElementsFonts").mockImplementation(
    () =>
      new Promise<FontFace[]>((resolve) => {
        finish = () => resolve([]);
      }),
  );
  const pending = classroomCommands.execute({
    name: "document.strokes",
    args: {
      strokes: [],
      text: "牛顿定律",
      bounds: { left: 180, top: 180, right: 780, bottom: 380 },
    },
  });
  const rejected = expect(pending).rejects.toMatchObject({
    name: "AbortError",
  });
  await waitFor(() => expect(fonts).toHaveBeenCalled());
  unmount();
  finish();
  await rejected;
  expect(api.updateScene).not.toHaveBeenCalled();
});

it("unfolds a complete courseware solid with one undo step and keeps unrelated writing", async () => {
  const { api, draw } = await setup();
  draw();
  const unrelated = (
    classroomCommands.read("document") as { ink: { id: string }[] }
  ).ink[0].id;
  await act(async () => {
    renderWidget(api, {
      id: "solid",
      kind: "cube",
      params: widgetDefaults(),
      position: { x: 300, y: 100 },
    });
  });
  const original = readWidgets(api)[0];
  await act(async () => {
    await animateSolid(
      api,
      original,
      {
        ...original,
        params: {
          ...original.params,
          solid: { ...original.params.solid, unfold: 1 },
        },
      },
      new AbortController().signal,
      0,
    );
  });
  expect(readWidgets(api)[0].params.solid.unfold).toBe(1);
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(readWidgets(api)[0].params.solid.unfold).toBe(0);
  expect(
    (classroomCommands.read("document") as { ink: { id: string }[] }).ink.some(
      (stroke) => stroke.id === unrelated,
    ),
  ).toBe(true);
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  expect(readWidgets(api)[0].params.solid.unfold).toBe(1);
});

it("cancels a courseware solid animation without a history entry or stale frames", async () => {
  const { api } = await setup();
  await act(async () => {
    renderWidget(api, {
      id: "solid",
      kind: "cylinder",
      params: widgetDefaults(),
      position: { x: 300, y: 100 },
    });
  });
  const original = readWidgets(api)[0];
  const controller = new AbortController();
  vi.useFakeTimers();
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = animateSolid(
      api,
      original,
      {
        ...original,
        params: {
          ...original.params,
          solid: { ...original.params.solid, unfold: 1 },
        },
      },
      controller.signal,
      160,
    ).catch((error) => error);
    await vi.advanceTimersByTimeAsync(80);
  });
  expect(readWidgets(api)[0].params.solid.unfold).toBeGreaterThan(0);
  await act(async () => {
    controller.abort();
    await vi.advanceTimersByTimeAsync(300);
  });
  expect(((await pending) as DOMException).name).toBe("AbortError");
  expect(readWidgets(api)[0].params.solid.unfold).toBe(0);
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(readWidgets(api)).toHaveLength(0);
});

it("retains coalesced pressure samples, renders varying widths and restores a cancelled barrel erasure", async () => {
  const { draw, svg, pointer, update } = await setup(undefined, {
    whiteboardPressure: true,
  });
  draw();
  const before = classroomCommands.read("document") as {
    ink: import("./documents").InkStroke[];
  };
  expect(before.ink[0].points).toEqual([
    [100, 100],
    [120, 110],
    [150, 120],
    [180, 140],
    [200, 140],
  ]);
  expect(before.ink[0].pressures).toEqual([0.6, 0.2, 0.8, 0.6, 0.6]);
  const widths = factoryBrushWidths(documentInkElement(before.ink[0]));
  expect(Math.max(...widths)).toBeGreaterThan(Math.min(...widths));
  expect(svg.querySelector("path")).toHaveAttribute(
    "fill",
    before.ink[0].color,
  );
  pointer("pointerdown", 150, 120, { button: 2, buttons: 2 });
  pointer("pointercancel", 150, 120);
  expect((classroomCommands.read("document") as typeof before).ink).toEqual(
    before.ink,
  );
  expect(update).not.toHaveBeenCalled();
});

it.each(["calculation", "function", "text"] as const)(
  "executes the %s pen on the visible courseware and preserves the hidden canvas",
  async (mode) => {
    const recognize = vi
      .spyOn(ocr, "recognizeHandwriting")
      .mockResolvedValue(
        mode === "calculation"
          ? "0.1+0.2="
          : mode === "function"
          ? "y=x^2"
          : "课堂笔记",
      );
    const { draw, update } = await setup(mode);
    vi.useFakeTimers();
    draw();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
      await vi.waitFor(() => {
        const visible = classroomCommands.read("document") as {
          ink: import("./documents").InkStroke[];
        };
        expect(
          visible.ink.some((stroke) =>
            mode === "function"
              ? stroke.plot?.plot.expression === "x^2"
              : mode === "text"
              ? stroke.text === "课堂笔记"
              : stroke.generated && stroke.shapeType === "freedraw",
          ),
        ).toBe(true);
      });
    });
    const { ink } = classroomCommands.read("document") as {
      ink: import("./documents").InkStroke[];
    };
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(recognize.mock.calls[0][5]).toEqual([
      [
        [100, 100],
        [120, 110],
        [150, 120],
        [180, 140],
        [200, 140],
      ],
    ]);
    if (mode === "function") {
      expect(ink.some((stroke) => stroke.plot?.plot.expression === "x^2")).toBe(
        true,
      );
    } else if (mode === "text") {
      expect(ink.find((stroke) => stroke.text)?.text).toBe("课堂笔记");
      expect(ink.filter((stroke) => stroke.fcInk)).toHaveLength(0);
    } else {
      expect(ink.filter((stroke) => stroke.generated).length).toBeGreaterThan(
        1,
      );
      expect(
        ink.filter((stroke) => stroke.fcInk && !stroke.generated),
      ).toHaveLength(1);
    }
    expect(update).not.toHaveBeenCalled();
  },
);

it("keeps a pending courseware graph when the next calculation runs and fails", async () => {
  let finishGraph!: (text: string) => void;
  let graphSignal!: AbortSignal;
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockImplementationOnce((_capture, signal) => {
      graphSignal = signal;
      return new Promise((resolve) => {
        finishGraph = resolve;
      });
    })
    .mockRejectedValueOnce(new Error("Unreadable calculation"));
  const { draw, pointer } = await setup("function");
  vi.useFakeTimers();
  draw();
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(recognize).toHaveBeenCalledTimes(1);
  await act(async () => {
    await classroomCommands.execute({
      name: "document.style",
      args: { pen: "calculation" },
    });
  });
  pointer("pointerdown", 500, 300);
  pointer("pointerup", 550, 340);
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(recognize).toHaveBeenCalledTimes(2);
  expect(graphSignal.aborted).toBe(false);
  await act(async () => finishGraph("y=x^2"));
  expect(
    currentInk().some((stroke) => stroke.plot?.plot.expression === "x^2"),
  ).toBe(true);
  expect(
    currentInk().filter((stroke) => stroke.fcInk && !stroke.generated),
  ).toHaveLength(2);
});

it("plots neighboring courseware functions independently when the calculation pen is selected before recognition", async () => {
  const jobs = new Map<number, (text: string) => void>();
  const recognize = vi.spyOn(ocr, "recognizeHandwriting").mockImplementation(
    async (_capture, _signal, _progress, _kind, _accept, strokes) =>
      new Promise((resolve) => {
        jobs.set(strokes![0][0][0], resolve);
      }),
  );
  const { draw, pointer } = await setup("function");
  vi.useFakeTimers();
  draw();
  pointer("pointerdown", 230, 100);
  pointer("pointerup", 330, 140);
  await act(async () => {
    await classroomCommands.execute({
      name: "document.style",
      args: { pen: "calculation" },
    });
  });
  expect(recognize).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(3000));
  expect(recognize.mock.calls.map((call) => call[5]?.length)).toEqual([1, 1]);

  await act(async () => jobs.get(230)!("y=x^2"));
  expect(
    currentInk().some((stroke) => stroke.plot?.plot.expression === "x^2"),
  ).toBe(true);
  expect(
    currentInk().some((stroke) => stroke.plot?.plot.expression === "x"),
  ).toBe(false);
  await act(async () => jobs.get(100)!("y=x"));
  expect(
    currentInk().some((stroke) => stroke.plot?.plot.expression === "x"),
  ).toBe(true);
});

it("recognizes a complete courseware calculation after the short equals pause", async () => {
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValue("11+11=");
  const { pointer, update } = await setup("calculation");
  vi.useFakeTimers();
  pointer("pointerdown", 100, 100);
  pointer("pointerup", 110, 140);
  pointer("pointerdown", 140, 100);
  pointer("pointerup", 150, 140);
  pointer("pointerdown", 180, 115);
  pointer("pointerup", 210, 115);
  pointer("pointerdown", 180, 125);
  pointer("pointerup", 210, 125);
  await act(async () => vi.advanceTimersByTimeAsync(79));
  expect(recognize).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  const { ink } = classroomCommands.read("document") as {
    ink: import("./documents").InkStroke[];
  };
  expect(recognize).toHaveBeenCalledTimes(1);
  const answer = ink.filter((stroke) => stroke.generated);
  expect(answer.length).toBeGreaterThan(1);
  expect(
    answer.every(
      (stroke) => stroke.shapeType === "freedraw" && stroke.points.length > 1,
    ),
  ).toBe(true);
  expect(
    ink.filter((stroke) => stroke.fcInk && !stroke.generated),
  ).toHaveLength(4);
  expect(update).not.toHaveBeenCalled();
});

it("discards recognition after its source is erased", async () => {
  let finish!: (text: string) => void;
  vi.spyOn(ocr, "recognizeHandwriting").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const { draw, update } = await setup("text");
  vi.useFakeTimers();
  draw();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1600);
  });
  const source = (
    classroomCommands.read("document") as {
      ink: import("./documents").InkStroke[];
    }
  ).ink;
  expect(documentSourceSignature(source)).toContain(source[0].id);
  await act(async () => {
    await classroomCommands.execute({
      name: "document.erase",
      args: { ids: source.map((stroke) => stroke.id) },
    });
    finish("迟到结果");
  });
  expect(
    (classroomCommands.read("document") as { ink: unknown[] }).ink,
  ).toHaveLength(0);
  expect(update).not.toHaveBeenCalled();
});

it("rejects a replacement if its source is deleted while loading the font", async () => {
  const { draw, update } = await setup();
  draw();
  const { ink } = classroomCommands.read("document") as {
    ink: import("./documents").InkStroke[];
  };
  let ready!: () => void;
  vi.spyOn(Fonts, "loadElementsFonts").mockReturnValue(
    new Promise((resolve) => {
      ready = () => resolve([]);
    }),
  );
  const pending = classroomCommands.execute({
    name: "document.text",
    args: {
      text: "课堂笔记",
      sourceIds: ink.map((stroke) => stroke.id),
      sourceSignature: documentSourceSignature(ink),
      presentation: "text",
      placement: "replace",
    },
  });
  await act(async () => {
    await classroomCommands.execute({ name: "document.clearInk" });
    ready();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
  expect(
    (classroomCommands.read("document") as { ink: unknown[] }).ink,
  ).toHaveLength(0);
  expect(update).not.toHaveBeenCalled();
});

const currentInk = () =>
  (
    classroomCommands.read("document") as {
      ink: import("./documents").InkStroke[];
    }
  ).ink;

it.each(["F=ma", "牛顿第二定律"])(
  "writes %s into visible courseware with one undo for the whole result",
  async (text) => {
    const { api, draw, update } = await setup();
    draw();
    const source = [...currentInk()];
    const hidden = vi.spyOn(api, "getSceneElements").mockImplementation(() => {
      throw new Error("Hidden board must not be read");
    });
    const renderer = new LessonCanvas(api, {
      sourceIds: source.map((stroke) => stroke.id),
    });
    await act(async () => {
      await renderer.command(
        validateLesson({
          steps: [
            {
              commands: [
                { type: "write_text", id: "explanation", text, duration: 0 },
              ],
            },
          ],
        }).steps[0].commands[0],
      );
    });
    const written = currentInk().filter(
      (stroke) => stroke.lesson === renderer.id,
    );
    expect(written.length).toBeGreaterThan(0);
    if (text === "F=ma") {
      expect(
        written.every(
          (stroke) => stroke.fcInk?.pen === "hard" && stroke.points.length > 1,
        ),
      ).toBe(true);
    } else {
      expect(written[0].fontFamily).toBe(5);
    }
    const area = classroomCommands.read("document.layout") as {
      viewport: { left: number; top: number; right: number; bottom: number };
    };
    for (const stroke of written) {
      const bounds = documentStrokeBounds(stroke);
      expect(bounds.left).toBeGreaterThanOrEqual(area.viewport.left - 1e-6);
      expect(bounds.right).toBeLessThanOrEqual(area.viewport.right + 1e-6);
      expect(bounds.bottom).toBeLessThanOrEqual(area.viewport.bottom + 1e-6);
    }
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(currentInk()).toEqual(source);
    await act(async () => {
      await classroomCommands.execute({ name: "document.redo" });
    });
    expect(
      currentInk().filter((stroke) => stroke.lesson === renderer.id),
    ).toEqual(written);
    expect(hidden).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  },
);

it("preserves unrelated handwriting added while a lesson word is paused when undoing that word", async () => {
  const { api, draw, pointer } = await setup();
  draw();
  const source = [...currentInk()];
  const renderer = new LessonCanvas(api, {
    sourceIds: source.map((stroke) => stroke.id),
  });
  vi.useFakeTimers();
  const pending = renderer.command(
    validateLesson({
      steps: [
        {
          commands: [
            { type: "write_text", id: "word", text: "F=ma", duration: 1 },
          ],
        },
      ],
    }).steps[0].commands[0],
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(160);
  });
  renderer.pause();
  pointer("pointerdown", 700, 100);
  pointer("pointermove", 740, 130);
  pointer("pointerup", 760, 140);
  const manual = currentInk().filter((stroke) => !stroke.lesson);
  expect(manual.length).toBeGreaterThan(source.length);
  renderer.resume();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1200);
    await pending;
  });
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(currentInk()).toEqual(manual);
});

it("does not send generated lesson strokes inside a writing surface back through handwriting recognition", async () => {
  const { api } = await setup();
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValue("Should not run");
  await act(async () => {
    await renderInsertion(api, insertionDefaults("fourline", { x: 60, y: 60 }));
  });
  const target = insertionWritingTargets(documentWritingParts(currentInk()))[0];
  const shape = documentInkElement({
    id: "generated-lesson",
    color: "#000000",
    width: 2,
    points: [
      [target.x + 12, target.y + 12],
      [target.x + 32, target.y + 24],
    ],
    fcInk: { version: 2, pen: "hard", unit: 1 },
  });
  vi.useFakeTimers();
  await act(async () => {
    await classroomCommands.execute({
      name: "document.draw",
      args: { shape, lesson: "teacher", progress: 1 },
    });
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
  expect(recognize).not.toHaveBeenCalled();
  expect(currentInk().some((stroke) => stroke.id === shape.id)).toBe(true);
});

it.each(["document.select", "document.move", "document.erase"])(
  "rejects stale mixed targets on visible courseware for %s",
  async (name) => {
    const { draw, update } = await setup();
    draw();
    const original = [...currentInk()];
    const snapshot = JSON.stringify(original);
    await act(async () => {
      await expect(
        classroomCommands.execute({
          name,
          args: { ids: [original[0].id, "missing"], dx: 10, dy: 20 },
        }),
      ).rejects.toThrow("missing");
      await expect(
        classroomCommands.execute({
          name,
          args: { ids: original[0].id, dx: 10, dy: 20 },
        }),
      ).rejects.toThrow();
    });
    expect(JSON.stringify(currentInk())).toBe(snapshot);
    expect(update).not.toHaveBeenCalled();
  },
);

it("reports object ids and actual movement before erasing only those annotations", async () => {
  const { draw, update } = await setup();
  draw();
  const original = currentInk()[0];
  await act(async () => {
    await expect(
      classroomCommands.execute({
        name: "document.select",
        args: { ids: [original.id] },
      }),
    ).resolves.toEqual({ ids: [original.id] });
    await expect(
      classroomCommands.execute({
        name: "document.move",
        args: { ids: [original.id], dx: 10, dy: 20 },
      }),
    ).resolves.toEqual({ ids: [original.id], dx: 10, dy: 20 });
  });
  expect(currentInk()[0].points).toEqual(
    original.points.map(([x, y]) => [x + 10, y + 20]),
  );
  await act(async () => {
    await expect(
      classroomCommands.execute({
        name: "document.erase",
        args: { ids: [original.id] },
      }),
    ).resolves.toEqual({ ids: [original.id] });
  });
  expect(currentInk()).toEqual([]);
  expect(update).not.toHaveBeenCalled();
});

it("commits flat agent ink and erases only the requested part of the visible annotation page", async () => {
  const { api, update } = await setup();
  const stop = registerCanvasCommands(api);
  const points = [
    [400, 300],
    [430, 280],
    [460, 300],
  ];
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "canvas.ink",
        args: { strokes: points, coordinateSpace: "scene", select: false },
      });
    });
    expect(currentInk()).toEqual([expect.objectContaining({ points })]);
    await act(async () => {
      await classroomCommands.execute({
        name: "canvas.erase",
        args: {
          region: [
            [415, 270],
            [445, 270],
            [445, 295],
            [415, 295],
          ],
          coordinateSpace: "scene",
        },
      });
    });
    expect(currentInk()).toHaveLength(2);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(currentInk()).toEqual([expect.objectContaining({ points })]);
    expect(update).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("resizes existing handwriting and CJK text together on visible courseware, then aligns them without touching the hidden board", async () => {
  const { draw, api, update } = await setup();
  draw();
  const stop = registerCanvasCommands(api);
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "document.text",
        args: {
          text: "牛顿第二定律",
          role: "title",
          presentation: "handwritten",
          placement: "center",
          sourceIds: [],
        },
      });
    });
    const original = currentInk();
    const title = original.find((stroke) => stroke.text === "牛顿第二定律")!;
    expect(title).toBeDefined();
    const boxes = original.map(documentStrokeBounds);
    const anchor = {
      x: Math.min(...boxes.map((box) => box.left)),
      y: Math.min(...boxes.map((box) => box.top)),
    };
    await act(async () => {
      await classroomCommands.execute({
        name: "canvas.resize",
        args: {
          ids: original.map((stroke) => stroke.id),
          scale: 1.5,
          anchor: "top-left",
        },
      });
    });
    expect(currentInk()).toHaveLength(original.length);
    const resizedTitle = currentInk().find((stroke) => stroke.id === title.id)!;
    expect(resizedTitle.fontSize).toBeCloseTo(title.fontSize! * 1.5);
    const originalInk = original.find((stroke) => !stroke.text)!;
    const resizedInk = currentInk().find(
      (stroke) => stroke.id === originalInk.id,
    )!;
    expect(resizedInk.points).toEqual(
      originalInk.points.map(([x, y]) => [
        anchor.x + (x - anchor.x) * 1.5,
        anchor.y + (y - anchor.y) * 1.5,
      ]),
    );
    expect(resizedInk.width).toBeCloseTo(originalInk.width * 1.5);
    const beforeAlign = currentInk().map(documentStrokeBounds);
    const width =
      Math.max(...beforeAlign.map((box) => box.right)) -
      Math.min(...beforeAlign.map((box) => box.left));
    await act(async () => {
      await classroomCommands.execute({
        name: "canvas.align",
        args: {
          ids: original.map((stroke) => stroke.id),
          horizontal: "center",
          vertical: "top",
        },
      });
    });
    const after = currentInk().map(documentStrokeBounds);
    const viewport = (
      classroomCommands.read("document.layout") as {
        viewport: { left: number; top: number; right: number };
      }
    ).viewport;
    const left = Math.min(...after.map((box) => box.left));
    const right = Math.max(...after.map((box) => box.right));
    expect((left + right) / 2).toBeCloseTo(
      (viewport.left + viewport.right) / 2,
    );
    expect(Math.min(...after.map((box) => box.top))).toBeCloseTo(viewport.top);
    expect(right - left).toBeCloseTo(width);
    expect(update).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it.each(["canvas.resize", "canvas.align"])(
  "rejects stale mixed courseware targets before %s changes any ink",
  async (name) => {
    const { draw, api } = await setup();
    draw();
    const before = JSON.stringify(currentInk());
    const stop = registerCanvasCommands(api);
    try {
      await act(async () => {
        await expect(
          classroomCommands.execute({
            name,
            args: {
              ids: [currentInk()[0].id, "missing"],
              ...(name === "canvas.resize"
                ? { scale: 2 }
                : { horizontal: "left" }),
            },
          }),
        ).rejects.toThrow("missing");
      });
      expect(JSON.stringify(currentInk())).toBe(before);
    } finally {
      stop();
    }
  },
);

it("centers voice writing on the visible courseware without inheriting a previous selection", async () => {
  const { draw, update } = await setup();
  draw();
  const original = [...currentInk()];
  await act(async () => {
    await classroomCommands.execute({
      name: "document.select",
      args: { ids: [original[0].id] },
    });
    await classroomCommands.execute({
      name: "document.text",
      args: { text: "1+1=2", presentation: "handwritten", placement: "center" },
    });
  });
  const answer = currentInk().find((stroke) => stroke.text === "1+1=2")!;
  const { viewport } = classroomCommands.read("document.layout") as {
    viewport: { left: number; top: number; right: number; bottom: number };
  };
  const box = documentStrokeBounds(answer);
  expect((box.left + box.right) / 2).toBeCloseTo(
    (viewport.left + viewport.right) / 2,
  );
  expect((box.top + box.bottom) / 2).toBeCloseTo(
    (viewport.top + viewport.bottom) / 2,
  );
  expect(
    currentInk().filter((stroke) =>
      original.some((source) => source.id === stroke.id),
    ),
  ).toEqual(original);
  expect(update).not.toHaveBeenCalled();
});

it("rewrites an unselected courseware title at its edited position and size", async () => {
  const { api, update } = await setup();
  const stop = registerCanvasCommands(api);
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "canvas.text",
        args: {
          text: "旧标题",
          role: "title",
          presentation: "handwritten",
          placement: "center",
        },
      });
    });
    const id = currentInk()[0].id;
    await act(async () => {
      await classroomCommands.execute({
        name: "canvas.resize",
        args: { ids: [id], scale: 1.5 },
      });
      await classroomCommands.execute({
        name: "canvas.move",
        args: { ids: [id], dx: 40, dy: 20 },
      });
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: [] },
      });
    });
    const original = currentInk()[0];
    await act(async () => {
      await expect(
        classroomCommands.execute({
          name: "canvas.text",
          args: { id, text: "改过的标题" },
        }),
      ).resolves.toEqual({ ids: [id] });
    });
    expect(currentInk()).toMatchObject([
      {
        id,
        text: "改过的标题",
        points: original.points,
        fontSize: original.fontSize,
        fontFamily: original.fontFamily,
      },
    ]);
    expect(update).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("drops centered writing when voice is stopped during font loading", async () => {
  await setup();
  let ready!: () => void;
  vi.spyOn(Fonts, "loadElementsFonts").mockReturnValue(
    new Promise((resolve) => {
      ready = () => resolve([]);
    }),
  );
  const cancel = new AbortController();
  const pending = classroomCommands.execute({
    name: "document.text",
    args: {
      text: "1+1=2",
      presentation: "handwritten",
      placement: "center",
      signal: cancel.signal,
    },
  });
  await act(async () => {
    cancel.abort();
    ready();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
  expect(currentInk()).toEqual([]);
});

it("keeps release coalesced samples and completes fountain geometry on the visible layer", async () => {
  const { pointer, svg } = await setup(undefined, {
    currentItemPenMode: "brush",
    whiteboardPressure: true,
  });
  pointer("pointerdown", 100, 100);
  pointer("pointermove", 150, 130);
  pointer("pointerup", 200, 140, {
    pressure: 0,
    getCoalescedEvents: () => [{ clientX: 175, clientY: 135, pressure: 0.4 }],
  });
  const [stroke] = currentInk();
  expect(stroke.points).toEqual([
    [100, 100],
    [150, 130],
    [175, 135],
    [200, 140],
  ]);
  expect(stroke.pressures).toEqual([0.6, 0.6, 0.4, 0]);
  expect(stroke.fcInk?.finished).toBe(true);
  expect(factoryBrushWidths(documentInkElement(stroke)).at(-1)).toBe(0);
  expect(svg.querySelector("path")?.getAttribute("d")).not.toMatch(
    /NaN|Infinity|a0,0/,
  );
});

it.each(["pointercancel", "lostpointercapture", "blur"])(
  "rolls back a growing palm on %s and rejects late pointer events",
  async (cancel) => {
    const { draw, pointer, svg } = await setup();
    draw();
    const before = currentInk();
    pointer("pointerdown", 150, 120, {
      pointerType: "touch",
      width: 8,
      height: 8,
    });
    pointer("pointermove", 170, 130, {
      pointerType: "touch",
      width: 70,
      height: 80,
    });
    expect(currentInk()).not.toEqual(before);
    expect(svg.querySelector("image[aria-hidden='true']")).toBeInTheDocument();
    if (cancel === "blur") {
      fireEvent.blur(window);
    } else {
      pointer(cancel, 170, 130);
    }
    expect(currentInk()).toEqual(before);
    expect(svg.hasPointerCapture(1)).toBe(false);
    expect(
      svg.querySelector("image[aria-hidden='true']"),
    ).not.toBeInTheDocument();
    pointer("pointermove", 250, 180);
    pointer("pointerup", 250, 180);
    expect(currentInk()).toEqual(before);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(currentInk()).toHaveLength(0);
  },
);

it("commits growing-palm erasure as one undo step and uses the shared eraser size", async () => {
  const { draw, pointer, svg } = await setup(undefined, { eraserSize: 120 });
  draw();
  const before = currentInk();
  pointer("pointerdown", 150, 120, {
    pointerType: "touch",
    width: 8,
    height: 8,
  });
  pointer("pointermove", 160, 125, {
    pointerType: "touch",
    width: 50,
    height: 60,
  });
  expect(svg.querySelector("image[aria-hidden='true']")).toHaveAttribute(
    "width",
    "120",
  );
  pointer("pointerup", 170, 130, {
    pointerType: "touch",
    width: 50,
    height: 60,
  });
  const erased = currentInk();
  expect(erased).not.toEqual(before);
  expect(
    erased.every(
      (stroke) =>
        stroke.id !== before[0].id ||
        stroke.points.length !== before[0].points.length,
    ),
  ).toBe(true);
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(currentInk()).toEqual(before);
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  expect(currentInk()).toEqual(erased);
});

it.each(["pointercancel", "lostpointercapture", "blur", "pointerup"])(
  "erases a courseware composite in explicit fine-touch object mode and handles %s atomically",
  async (end) => {
    const { api, draw, pointer, unmount } = await setup(undefined, {
      eraserMode: "object",
      eraserSize: 12,
    });
    try {
      draw();
      await act(async () => {
        renderWidget(api, {
          id: "object-eraser-cube",
          kind: "cube",
          params: widgetDefaults(),
          position: { x: 300, y: 100 },
        });
      });
      const before = currentInk();
      const part = before.find((stroke) => stroke.widget)!;
      const at = part.points[0];
      await act(async () => {
        await classroomCommands.execute({
          name: "document.tool",
          args: { tool: "eraser" },
        });
      });
      pointer("pointerdown", at[0], at[1], {
        pointerType: "touch",
        width: 4,
        height: 4,
      });
      pointer("pointermove", at[0] + 1, at[1], {
        pointerType: "touch",
        width: 4,
        height: 4,
      });
      expect(currentInk().some((stroke) => stroke.widget)).toBe(false);
      expect(currentInk().some((stroke) => stroke.id === before[0].id)).toBe(
        true,
      );
      if (end === "blur") {
        fireEvent.blur(window);
      } else {
        pointer(end, at[0] + 1, at[1], {
          pointerType: "touch",
          width: 4,
          height: 4,
        });
      }
      if (end !== "pointerup") {
        expect(currentInk()).toEqual(before);
      } else {
        const erased = currentInk();
        await act(async () => {
          await classroomCommands.execute({ name: "document.undo" });
        });
        expect(currentInk()).toEqual(before);
        await act(async () => {
          await classroomCommands.execute({ name: "document.redo" });
        });
        expect(currentInk()).toEqual(erased);
      }
      expect(api.getAppState().eraserMode).toBe("object");
    } finally {
      unmount();
    }
  },
);

it.each(["pointerup", "pointercancel"])(
  "uses the shared region eraser only on release and handles %s without partial deletion",
  async (end) => {
    const { draw, pointer, svg, unmount } = await setup(undefined, {
      eraserMode: "region",
    });
    try {
      draw();
      pointer("pointerdown", 500, 300);
      pointer("pointerup", 600, 300);
      const before = currentInk();
      await act(async () => {
        await classroomCommands.execute({
          name: "document.tool",
          args: { tool: "eraser" },
        });
      });
      pointer("pointerdown", 80, 80);
      pointer("pointermove", 220, 80);
      pointer("pointermove", 220, 160);
      pointer("pointermove", 80, 160);
      expect(currentInk()).toEqual(before);
      expect(
        svg.querySelector("polyline[aria-hidden='true']"),
      ).toBeInTheDocument();
      pointer(end, 80, 80);
      if (end === "pointercancel") {
        expect(currentInk()).toEqual(before);
      } else {
        expect(currentInk().map((stroke) => stroke.id)).toEqual([before[1].id]);
        await act(async () => {
          await classroomCommands.execute({ name: "document.undo" });
        });
        expect(currentInk()).toEqual(before);
        await act(async () => {
          await classroomCommands.execute({ name: "document.redo" });
        });
        expect(currentInk().map((stroke) => stroke.id)).toEqual([before[1].id]);
      }
    } finally {
      unmount();
    }
  },
);

it("clips only the circled courseware stroke fragment and restores its original trajectory with undo and redo", async () => {
  const { pointer, draw, unmount } = await setup(undefined, {
    eraserMode: "region",
    whiteboardPressure: true,
  });
  try {
    draw();
    pointer("pointerdown", 500, 300);
    pointer("pointerup", 600, 300);
    const before = currentInk();
    await act(async () => {
      await classroomCommands.execute({
        name: "document.tool",
        args: { tool: "eraser" },
      });
    });
    pointer("pointerdown", 145, 70);
    pointer("pointermove", 165, 70);
    pointer("pointermove", 165, 170);
    pointer("pointermove", 145, 170);
    expect(currentInk()).toEqual(before);
    pointer("pointerup", 145, 70);
    const cut = currentInk();
    expect(cut).toHaveLength(3);
    expect(cut[2]).toEqual(before[1]);
    expect(cut[0].points.at(-1)![0]).toBeCloseTo(145);
    expect(cut[1].points[0][0]).toBeCloseTo(165);
    expect(cut[0].points.every(([x]) => x <= 145 + 1e-6)).toBe(true);
    expect(cut[1].points.every(([x]) => x >= 165 - 1e-6)).toBe(true);
    expect(
      cut
        .slice(0, 2)
        .every((stroke) => stroke.pressures?.length === stroke.points.length),
    ).toBe(true);
    expect(before[0].points.length).toBeGreaterThan(1);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(currentInk()).toEqual(before);
    await act(async () => {
      await classroomCommands.execute({ name: "document.redo" });
    });
    expect(currentInk()).toEqual(cut);
  } finally {
    unmount();
  }
});

it("changes only the current document eraser and starts with red ink", async () => {
  const { api, draw, unmount } = await setup();
  const stop = registerCanvasCommands(api);
  try {
    draw();
    expect(currentInk()[0].color).toBe("#dc2626");
    const before = api.getAppState();
    await act(async () => {
      await classroomCommands.execute({
        name: "canvas.configure",
        args: { eraserMode: "object", eraserSize: 120 },
      });
    });
    expect(classroomCommands.read("document")).toMatchObject({
      configuration: { eraser: { mode: "object", size: 120 } },
    });
    expect(api.getAppState()).toEqual(before);
    expect(
      screen.queryByRole("button", { name: t("fcboard.erase_annotations") }),
    ).toBeNull();
  } finally {
    stop();
    unmount();
  }
});

it.each(["palm", "barrel"])(
  "uses the selected object mode for a palm and local erasure for a %s contact",
  async (contact) => {
    const { pointer, unmount } = await setup(undefined, {
      eraserMode: "object",
      eraserSize: 12,
    });
    try {
      pointer("pointerdown", 100, 100);
      pointer("pointermove", 500, 100);
      pointer("pointerup", 500, 100);
      const before = currentInk();
      const input =
        contact === "palm"
          ? { pointerType: "touch", width: 40, height: 42 }
          : { pointerType: "pen", button: 5, buttons: 32 };
      pointer("pointerdown", 300, 100, input);
      pointer("pointerup", 304, 100, input);
      if (contact === "palm") {
        expect(currentInk()).toHaveLength(0);
      } else {
        expect(currentInk()).toHaveLength(2);
        expect(currentInk()[0].points.at(-1)![0]).toBeLessThan(300);
        expect(currentInk()[1].points[0][0]).toBeGreaterThan(304);
      }
      await act(async () => {
        await classroomCommands.execute({ name: "document.undo" });
      });
      expect(currentInk()).toEqual(before);
    } finally {
      unmount();
    }
  },
);

it("keeps writing when palm erasure is disabled and promotes an in-stroke barrel button", async () => {
  const { pointer, svg } = await setup(undefined, { palmEraser: false });
  pointer("pointerdown", 100, 100, {
    pointerType: "touch",
    width: 80,
    height: 80,
  });
  pointer("pointermove", 200, 100, {
    pointerType: "touch",
    width: 80,
    height: 80,
  });
  pointer("pointerup", 200, 100, {
    pointerType: "touch",
    width: 80,
    height: 80,
  });
  const before = currentInk();
  expect(before).toHaveLength(1);
  pointer("pointerdown", 150, 100);
  pointer("pointermove", 150, 100, { button: 2, buttons: 2 });
  expect(svg.querySelector("image[aria-hidden='true']")).toBeInTheDocument();
  expect(currentInk()).not.toEqual(before);
  pointer("pointercancel", 150, 100);
  expect(currentInk()).toEqual(before);
});

it("duplicates selected courseware ink as one undoable action with independent IDs", async () => {
  const { draw, update } = await setup();
  draw();
  const before = currentInk();
  await act(async () => {
    await classroomCommands.execute({
      name: "document.select",
      args: { ids: before.map((stroke) => stroke.id) },
    });
    await classroomCommands.execute({ name: "document.duplicate" });
  });
  const after = currentInk();
  expect(after).toHaveLength(2);
  expect(after[0]).toBe(before[0]);
  expect(after[1].id).not.toBe(before[0].id);
  expect(after[1].pressures).toEqual(before[0].pressures);
  expect(after[1].fcInk).toEqual(before[0].fcInk);
  expect(after[1].points[0][0]).toBeGreaterThan(before[0].points[0][0]);
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(currentInk()).toEqual(before);
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  expect(currentInk()).toEqual(after);
  expect(update).not.toHaveBeenCalled();
});

it("scales courseware objects at the corner, moves them from the interior and restores cancelled gestures without splitting ink", async () => {
  const strokes = [100, 300].map((x, index) => ({
    id: index ? "second" : "first",
    points: [
      [x, 100],
      [x + 40, 140],
    ] as [number, number][],
    color: "#000",
    width: 2,
  }));
  vi.mocked(loadInk).mockResolvedValue({ 0: strokes });
  const { pointer, svg } = await setup();
  await act(() =>
    classroomCommands.execute({
      name: "document.tool",
      args: { tool: "selection" },
    }),
  );
  const context = () =>
    classroomCommands.read("document") as {
      ink: { id: string; points: [number, number][] }[];
      selection: string[];
      region: [number, number][];
      selectionInProgress: boolean;
    };
  const circle = () => {
    pointer("pointerdown", 80, 80);
    pointer("pointermove", 160, 80);
    pointer("pointermove", 160, 160);
    pointer("pointerup", 80, 160);
  };
  circle();
  expect(context().selection).toEqual(["first"]);
  expect(context().region).toEqual([
    [80, 80],
    [160, 80],
    [160, 160],
    [80, 160],
  ]);
  expect(svg.querySelectorAll("[data-document-region]")).toHaveLength(1);
  pointer("pointerdown", 160, 160);
  pointer("pointermove", 200, 200);
  expect(context().ink[0].points[0]).toEqual([110, 110]);
  pointer("pointercancel", 200, 200);
  expect(context().ink[0].points[0]).toEqual([100, 100]);
  expect(context().region[2]).toEqual([160, 160]);
  pointer("pointerdown", 160, 160);
  expect(context().selectionInProgress).toBe(true);
  pointer("pointerup", 240, 240);
  expect(context().selection).toEqual(["first"]);
  expect(context().ink[0].points).toEqual([
    [120, 120],
    [200, 200],
  ]);
  expect(context().ink[1]).toEqual(strokes[1]);
  expect(context().region[2]).toEqual([240, 240]);
  await act(() => classroomCommands.execute({ name: "document.undo" }));
  expect(context().ink).toEqual(strokes);
  circle();
  pointer("pointerdown", 120, 120);
  pointer("pointermove", 160, 150);
  expect(context().ink[0].points[0]).toEqual([140, 130]);
  pointer("pointercancel", 160, 150);
  expect(context().ink).toEqual(strokes);
  expect(context().region[0]).toEqual([80, 80]);
  pointer("pointerdown", 120, 120);
  pointer("pointerup", 160, 150);
  expect(context().region[0]).toEqual([120, 110]);
  expect(context().ink[0].points[0]).toEqual([140, 130]);
  await act(() => classroomCommands.execute({ name: "document.undo" }));
  expect(context().ink).toEqual(strokes);
  expect(context().region).toEqual([]);
});

it("clears a courseware selection immediately when a new outside gesture starts and leaves no empty frame for a tap", async () => {
  vi.mocked(loadInk).mockResolvedValue({
    0: [
      {
        id: "ink",
        points: [
          [100, 100],
          [140, 140],
        ],
        width: 2,
        color: "#000",
      },
    ],
  });
  const { pointer } = await setup();
  await act(() =>
    classroomCommands.execute({
      name: "document.tool",
      args: { tool: "selection" },
    }),
  );
  const context = () =>
    classroomCommands.read("document") as {
      region: [number, number][];
      selection: string[];
    };
  pointer("pointerdown", 80, 80);
  pointer("pointermove", 160, 80);
  pointer("pointermove", 160, 160);
  pointer("pointerup", 80, 160);
  expect(context().region[0]).toEqual([80, 80]);
  pointer("pointerdown", 600, 400);
  expect(context().region).toEqual([]);
  expect(context().selection).toEqual([]);
  pointer("pointerup", 601, 401);
  expect(context().region).toEqual([]);
});

it("keeps original protractor bitmaps as two editable courseware image objects through scaling and undo", async () => {
  const { api } = await setup();
  await act(async () => {
    renderWidget(api, {
      id: "native-protractor",
      kind: "protractor",
      params: {
        ...widgetDefaults(),
        size: 0.7,
        gizmo: { unit: 1, scaleUnit: 1, needle: 600, ball: 80 },
      },
      position: { x: 200, y: 120 },
    });
  });
  const original = currentInk();
  expect(original).toHaveLength(4);
  const images = original.filter((stroke) => stroke.image);
  expect(images).toHaveLength(2);
  expect(
    images.every((stroke) =>
      stroke.image!.startsWith("data:image/png;base64,"),
    ),
  ).toBe(true);
  const changed = documentTools.scaleDocumentStroke(
    images[0],
    { x: 0, y: 0 },
    2,
  );
  expect(changed.image).toBe(images[0].image);
  expect(changed.imageWidth).toBeCloseTo(images[0].imageWidth! * 2);
  expect(changed.widget!.params.size).toBeCloseTo(1.4);
  expect(changed.widget!.params.gizmo).toMatchObject({
    unit: 2,
    scaleUnit: 2,
    needle: 600,
    ball: 80,
  });
  await act(async () => {
    await classroomCommands.execute({ name: "document.undo" });
  });
  expect(currentInk()).toHaveLength(0);
  await act(async () => {
    await classroomCommands.execute({ name: "document.redo" });
  });
  expect(
    currentInk()
      .filter((stroke) => stroke.image)
      .map((stroke) => stroke.image),
  ).toEqual(images.map((stroke) => stroke.image));
});

it.each(["hard", "brush", "highlighter", "dashed", "rainbow"] as const)(
  "uses the same real %s pen for AI courseware strokes without changing the global tool",
  async (pen) => {
    const host = await setup();
    try {
      const before = host.api.getAppState();
      await act(async () => {
        await classroomCommands.execute({
          name: "document.strokes",
          args: {
            strokes: [
              [
                [100, 100],
                [150, 80],
                [180, 130],
              ],
            ],
            pen,
            color: "#2367ab",
            width: 4,
            opacity: 80,
            select: false,
          },
        });
      });
      const ink = documentSharing.current()!.ink;
      expect(ink).toHaveLength(1);
      expect(ink[0].fcInk).toMatchObject({
        pen,
        version: pen === "brush" ? 3 : 2,
        finished: true,
      });
      expect(ink[0].color).toBe("#2367ab");
      expect(ink[0].opacity).toBe(pen === "highlighter" ? 35 : 80);
      expect(ink[0].strokeStyle).toBe(pen === "dashed" ? "dashed" : "solid");
      expect(host.api.getAppState()).toEqual(before);
    } finally {
      host.unmount();
    }
  },
);

it("applies courseware border/fill/alpha as one undo, and performs actual hierarchy/lock actions through the common canvas commands", async () => {
  const rows: InkStroke[] = [
    {
      id: "a",
      color: "#000000",
      width: 2,
      points: [
        [100, 100],
        [200, 100],
        [200, 180],
        [100, 180],
        [100, 100],
      ],
      shapeType: "rectangle",
    },
    {
      id: "b",
      color: "#000000",
      width: 2,
      points: [
        [250, 100],
        [350, 100],
      ],
    },
  ];
  vi.mocked(loadInk).mockResolvedValue({ 0: rows });
  const { api, unmount } = await setup();
  const stop = registerCanvasCommands(api);
  const read = () =>
    classroomCommands.read("document") as { ink: InkStroke[]; page: number };
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: ["a"] },
      });
      await classroomCommands.execute({
        name: "canvas.style",
        args: {
          color: "#ff0000",
          background: "#7fec50",
          fillStyle: "solid",
          strokeStyle: "dashed",
          width: 4,
          opacity: 50,
        },
      });
    });
    expect(read().ink[0]).toMatchObject({
      color: "#ff0000",
      fill: "#7fec50",
      strokeStyle: "dashed",
      width: 4,
      opacity: 50,
    });
    expect(read().ink[1]).toEqual(rows[1]);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read().ink).toEqual(rows);
    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: ["a"] },
      });
      await classroomCommands.execute({
        name: "canvas.action",
        args: { action: "bringToFront" },
      });
    });
    expect(read().ink.map((stroke) => stroke.id)).toEqual(["b", "a"]);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read().ink.map((stroke) => stroke.id)).toEqual(["a", "b"]);
    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: ["a"] },
      });
      await classroomCommands.execute({
        name: "canvas.action",
        args: { action: "toggleElementLock" },
      });
    });
    expect(read().ink[0].locked).toBe(true);
    await expect(
      classroomCommands.execute({
        name: "canvas.style",
        args: { color: "#ffffff" },
      }),
    ).rejects.toThrow(t("fcboard.selection_unlock_first"));
    await expect(
      classroomCommands.execute({
        name: "document.erase",
        args: { ids: ["a"] },
      }),
    ).rejects.toThrow(t("fcboard.selection_unlock_first"));
    await expect(
      classroomCommands.execute({
        name: "canvas.align",
        args: { horizontal: "center" },
      }),
    ).rejects.toThrow(t("fcboard.selection_unlock_first"));
    await act(async () => {
      await classroomCommands.execute({
        name: "canvas.action",
        args: { action: "toggleElementLock" },
      });
    });
    expect(read().ink[0].locked).toBe(false);
  } finally {
    stop();
    unmount();
  }
});

it("reads a courseware sketch before replacing it in the visible one-based page", async () => {
  const { api, draw, pointer, unmount } = await setup();
  const stop = registerCanvasCommands(api);
  vi.spyOn(documentTools, "inkSnapshot").mockResolvedValue(
    "data:image/png;base64,viewport" as DataURL,
  );
  vi.spyOn(ai, "cropImage").mockResolvedValue(
    "data:image/png;base64,selected" as DataURL,
  );
  const recognize = vi.spyOn(ocr, "recognizeHandwriting");
  const classify = vi.spyOn(ai, "chat").mockResolvedValue(
    JSON.stringify({
      prompt: "A photorealistic apple",
      transparent: false,
      sketch: { left: 0, top: 0, right: 1, bottom: 1 },
    }),
  );
  const generate = vi
    .spyOn(imageGeneration, "generateImage")
    .mockResolvedValue({
      dataURL: "data:image/png;base64,full-result" as DataURL,
      mimeType: "image/png",
      width: 300,
      height: 200,
    });
  const controls = render(<SelectionActions api={api} />);
  try {
    draw();
    await act(async () => {
      await classroomCommands.execute({
        name: "document.tool",
        args: { tool: "selection" },
      });
    });
    pointer("pointerdown", 70, 70);
    pointer("pointermove", 240, 70);
    pointer("pointermove", 240, 190);
    pointer("pointermove", 70, 190);
    pointer("pointerup", 70, 70);
    fireEvent.click(await screen.findByRole("button", { name: "AI" }));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(
        screen.getByRole("menuitem", { name: t("fcboard.selection_creative") }),
      );
      await act(async () => vi.advanceTimersByTimeAsync(3000));
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() =>
      expect(
        (classroomCommands.read("document") as { ink: InkStroke[] }).ink.some(
          (stroke) => stroke.image === "data:image/png;base64,full-result",
        ),
      ).toBe(true),
    );
    expect(classify).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledWith(
      "A photorealistic apple",
      expect.any(AbortSignal),
      { referenceImage: "data:image/png;base64,selected", transparent: false },
    );
    expect(recognize).not.toHaveBeenCalled();
  } finally {
    controls.unmount();
    stop();
    unmount();
  }
});

it("persists courseware text size/bold, edits inline without a ghost, and restores each transaction with undo", async () => {
  const original: InkStroke = {
    id: "editable-text",
    points: [[120, 100]],
    color: "#000000",
    width: 1,
    text: "Original",
    fontSize: 24,
  };
  vi.mocked(loadInk).mockResolvedValue({ 0: [original] });
  const { api, svg, unmount } = await setup();
  const stop = registerCanvasCommands(api);
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: [original.id] },
      });
      await classroomCommands.execute({
        name: "canvas.style",
        args: { fontSize: 48, fontWeight: 700 },
      });
    });
    expect(currentInk()[0]).toMatchObject({
      text: "Original",
      fontSize: 48,
      fontWeight: 700,
    });
    expect(svg.querySelector("text")).toHaveAttribute("font-weight", "700");
    await act(async () => {
      await classroomCommands.execute({ name: "canvas.editText" });
    });
    const editor = screen.getByRole("textbox", { name: t("buttons.edit") });
    expect(svg.querySelector("text")).toBeNull();
    fireEvent.change(editor, { target: { value: "Changed\nLine two" } });
    fireEvent.blur(editor);
    expect(currentInk()[0]).toMatchObject({
      text: "Changed\nLine two",
      fontSize: 48,
      fontWeight: 700,
    });
    expect(svg.querySelector("text")).toHaveTextContent("ChangedLine two");
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(currentInk()[0]).toMatchObject({
      text: "Original",
      fontSize: 48,
      fontWeight: 700,
    });
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(currentInk()).toEqual([original]);
    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: [original.id] },
      });
      await classroomCommands.execute({ name: "canvas.editText" });
    });
    fireEvent.change(screen.getByRole("textbox", { name: t("buttons.edit") }), {
      target: { value: "Cancelled" },
    });
    fireEvent.keyDown(
      screen.getByRole("textbox", { name: t("buttons.edit") }),
      { key: "Escape" },
    );
    expect(currentInk()).toEqual([original]);
  } finally {
    stop();
    unmount();
  }
});

it("crops courseware images from their original pixels, persists the SVG window, and rejects stale page/source commits", async () => {
  const original: InkStroke = {
    id: "crop-courseware",
    points: [[100, 100]],
    color: "#000000",
    width: 1,
    image: "data:image/png;base64,source",
    imageWidth: 400,
    imageHeight: 200,
  };
  vi.mocked(loadInk).mockResolvedValue({ 0: [original] });
  const { svg, unmount } = await setup();
  try {
    await act(async () => {
      await classroomCommands.execute({
        name: "document.cropImage",
        args: {
          id: original.id,
          page: 1,
          sourceSignature: documentSourceSignature([original]),
          x: 200,
          y: 100,
          width: 300,
          height: 200,
          crop: {
            x: 400,
            y: 0,
            width: 1200,
            height: 800,
            naturalWidth: 1600,
            naturalHeight: 800,
          },
        },
      });
    });
    expect(currentInk()[0]).toMatchObject({
      image: original.image,
      points: [[200, 100]],
      imageWidth: 300,
      imageHeight: 200,
      imageCrop: { x: 400, width: 1200, naturalWidth: 1600 },
    });
    expect(svg.querySelector('svg[viewBox="400 0 1200 800"]')).not.toBeNull();
    expect(svg.querySelector("image")).toHaveAttribute("href", original.image);
    await expect(
      classroomCommands.execute({
        name: "document.cropImage",
        args: {
          id: original.id,
          page: 1,
          sourceSignature: documentSourceSignature([original]),
          x: 200,
          y: 100,
          width: 300,
          height: 200,
          crop: {
            x: 400,
            y: 0,
            width: 1200,
            height: 800,
            naturalWidth: 1600,
            naturalHeight: 800,
          },
        },
      }),
    ).rejects.toThrow();
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(currentInk()).toEqual([original]);
  } finally {
    unmount();
  }
});

it("merges document expressions through the real selection menu, preserving one-step undo", async () => {
  const { api, unmount } = await setup();
  const controls = render(<SelectionActions api={api} />);
  try {
    await act(async () => {
      for (const expression of ["x-1", "x+1"]) {
        await classroomCommands.execute({
          name: "document.text",
          args: {
            text: `y=${expression}`,
            presentation: "text",
            sourceIds: [],
            placement: "center",
          },
        });
        const source = currentInk().find(
          (stroke) => stroke.text === `y=${expression}`,
        )!;
        drawPlot(
          api,
          { ...defaultPlot, expression },
          { x: 300, y: 250 },
          [],
          undefined,
          true,
          undefined,
          [source.id],
        );
      }
    });
    const before = currentInk();
    expect(before).toHaveLength(4);
    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: {
          ids: before
            .filter((stroke) => stroke.text)
            .map((stroke) => stroke.id),
        },
      });
    });
    const mergeButton = await screen.findByRole("button", {
      name: t("fcboard.functionGraph.merge"),
    });
    expect(mergeButton).toBeVisible();
    fireEvent.click(mergeButton);
    await waitFor(() =>
      expect(
        (classroomCommands.read("document") as { ink: InkStroke[] }).ink,
      ).toHaveLength(3),
    );
    const merged = (
      classroomCommands.read("document") as { ink: InkStroke[] }
    ).ink.find((stroke) => stroke.plot)!;
    expect(
      new Set([merged.plot!.plot.expression, ...merged.plot!.plot.compare!]),
    ).toEqual(new Set(["x-1", "x+1"]));
    expect(merged.image).toMatch(/^data:image\/png/);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(
      (classroomCommands.read("document") as { ink: InkStroke[] }).ink,
    ).toEqual(before);
  } finally {
    controls.unmount();
    unmount();
  }
});

it("moves and recolors a selected courseware graph with real Canvas input and independent history", async () => {
  const { api, unmount } = await setup();
  try {
    await act(async () => {
      drawPlot(api, { ...defaultPlot, expression: "x" }, { x: 300, y: 250 });
    });
    const read = () =>
      (classroomCommands.read("document") as { ink: InkStroke[] }).ink[0];
    const before = read();
    const image = vi.spyOn(functionDrawing, "functionGraphImage");
    const canvas = document.querySelector<HTMLCanvasElement>(
      ".fc-inline-function canvas",
    )!;
    expect(getComputedStyle(canvas).pointerEvents).toBe("auto");
    const captures = new Set<number>();
    Object.assign(canvas, {
      setPointerCapture: (id: number) => captures.add(id),
      hasPointerCapture: (id: number) => captures.has(id),
      releasePointerCapture: (id: number) => captures.delete(id),
    });
    const input = (type: string, x: number, y: number) =>
      fireEvent(
        canvas,
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          pointerId: 9,
          pointerType: "touch",
          button: 0,
          clientX: x,
          clientY: y,
        }),
      );
    input("pointerdown", 200, 200);
    input("pointermove", 250, 230);
    expect(read().points[0][0]).toBeCloseTo(before.points[0][0] + 50);
    input("pointerup", 250, 230);
    expect(read().points[0][0]).toBeCloseTo(before.points[0][0] + 50);
    expect(read().points[0][1]).toBeCloseTo(before.points[0][1] + 30);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read()).toEqual(before);
    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: [before.id] },
      });
      await classroomCommands.execute({
        name: "document.style",
        args: { width: 6, strokeStyle: "dashed" },
      });
    });
    expect(image).toHaveBeenLastCalledWith(before.plot!.plot, before.color, {
      width: 6,
      strokeStyle: "dashed",
      scale: before.imageWidth! / functionDrawing.plotSize.width,
    });
    expect(read()).toMatchObject({ width: 6, strokeStyle: "dashed" });
    expect(
      document
        .querySelector(".fc-inline-function")!
        .querySelector("button,input,textarea,form,nav,output"),
    ).toBeNull();
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read()).toEqual(before);

    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: [before.id] },
      });
    });
    await act(async () => {
      await classroomCommands.execute({
        name: "document.style",
        args: { color: "#d32941" },
      });
    });
    expect(image).toHaveBeenCalledWith(before.plot!.plot, "#d32941", {
      width: before.width,
      strokeStyle: before.strokeStyle,
      scale: before.imageWidth! / functionDrawing.plotSize.width,
    });
    expect(read().color).toBe("#d32941");
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read()).toEqual(before);
  } finally {
    unmount();
  }
});

it("starts a courseware graph pinch directly from the annotation surface without prior graph selection", async () => {
  const { api, unmount } = await setup();
  try {
    await act(async () => {
      drawPlot(api, { ...defaultPlot, expression: "x" }, { x: 300, y: 250 });
    });
    const read = () =>
      (classroomCommands.read("document") as { ink: InkStroke[] }).ink[0];
    const before = read();
    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: [] },
      });
    });
    expect(document.querySelector(".fc-inline-function canvas")).toBeNull();
    const bounds = documentTools.documentStrokeBounds(before);
    const x = (bounds.left + bounds.right) / 2;
    const y = (bounds.top + bounds.bottom) / 2;
    const pointer = (
      target: Element,
      type: string,
      id: number,
      clientX: number,
      clientY: number,
    ) => {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        clientX,
        clientY,
      });
      Object.assign(event, {
        pointerId: id,
        pointerType: "touch",
        isPrimary: id === 51,
      });
      fireEvent(target, event);
    };
    pointer(
      document.getElementById(`fc-inline-function-${before.id}`)!,
      "pointerdown",
      51,
      x,
      y,
    );
    const canvas = document.querySelector<HTMLCanvasElement>(
      ".fc-inline-function canvas",
    )!;
    expect(canvas).not.toBeNull();
    const captures = new Set([51]);
    Object.assign(canvas, {
      setPointerCapture: (id: number) => captures.add(id),
      hasPointerCapture: (id: number) => captures.has(id),
      releasePointerCapture: (id: number) => captures.delete(id),
    });
    pointer(canvas, "pointerdown", 52, x + 100, y);
    pointer(canvas, "pointermove", 52, x + 170, y);
    pointer(canvas, "pointerup", 52, x + 170, y);
    pointer(canvas, "pointerup", 51, x, y);
    await waitFor(() => expect(read().plot?.plot.view).toBeDefined());
    expect(read()).toMatchObject({
      anchor: before.anchor,
      imageWidth: before.imageWidth,
      imageHeight: before.imageHeight,
    });
    expect(
      (classroomCommands.read("document") as { selectionInProgress: boolean })
        .selectionInProgress,
    ).toBe(false);
  } finally {
    unmount();
  }
});

it("returns a courseware function to the writable annotation plane and restores floating ownership with undo", async () => {
  const { api, pointer, unmount } = await setup();
  try {
    await act(async () => {
      drawPlot(api, { ...defaultPlot, expression: "x" }, { x: 300, y: 250 });
    });
    const read = () =>
      (classroomCommands.read("document") as { ink: InkStroke[] }).ink;
    const before = read()[0];
    await act(async () => {
      await classroomCommands.execute({
        name: "document.select",
        args: { ids: [before.id] },
      });
      await classroomCommands.execute({
        name: "document.action",
        args: { action: "sendToBack" },
      });
    });
    expect(
      document.getElementById(`fc-inline-function-${before.id}`),
    ).toBeNull();
    expect(
      (classroomCommands.read("document") as { selection: string[] }).selection,
    ).toEqual([before.id]);
    await act(async () => {
      await classroomCommands.execute({
        name: "document.tool",
        args: { tool: "freedraw" },
      });
    });
    expect(read()[0].plot?.layer).toBe("board");
    expect(
      document.getElementById(`fc-inline-function-${before.id}`),
    ).toBeNull();
    const bounds = documentStrokeBounds(before);
    pointer("pointerdown", bounds.left + 30, bounds.top + 30);
    pointer("pointermove", bounds.left + 80, bounds.top + 60);
    pointer("pointerup", bounds.left + 100, bounds.top + 70);
    expect(read()).toHaveLength(2);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read()).toHaveLength(1);
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read()).toEqual([before]);
    expect(
      document.getElementById(`fc-inline-function-${before.id}`),
    ).not.toBeNull();
  } finally {
    unmount();
  }
});

it("erases a floating courseware graph with the real palm transaction instead of dragging it", async () => {
  const { api, pointer, unmount } = await setup(undefined, {
    eraserMode: "object",
  });
  try {
    await act(async () => {
      drawPlot(api, { ...defaultPlot, expression: "x" }, { x: 300, y: 250 });
    });
    const read = () =>
      (classroomCommands.read("document") as { ink: InkStroke[] }).ink;
    const before = read()[0];
    const bounds = documentStrokeBounds(before);
    const x = (bounds.left + bounds.right) / 2;
    const y = (bounds.top + bounds.bottom) / 2;
    const event = new MouseEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: x,
      clientY: y,
    });
    Object.assign(event, {
      pointerId: 9,
      pointerType: "touch",
      isPrimary: true,
      width: 90,
      height: 80,
    });
    fireEvent(
      document.getElementById(`fc-inline-function-${before.id}`)!,
      event,
    );
    expect(read()).toHaveLength(0);
    pointer("pointerup", x, y, {
      pointerId: 9,
      pointerType: "touch",
      width: 90,
      height: 80,
    });
    await act(async () => {
      await classroomCommands.execute({ name: "document.undo" });
    });
    expect(read()).toEqual([before]);
  } finally {
    unmount();
  }
});

it("uses the actual courseware circle for a word card while keeping whole-object handles and mapping the crop during a move", async () => {
  saveSettings(
    { ...defaults, apiKey: "test-study-key", translationProvider: "cloud" },
    false,
  );
  const sentence: InkStroke = {
    id: "language-sentence",
    text: "Force and inertia in one sentence",
    points: [[100, 100]],
    fontSize: 28,
    color: "#000000",
    width: 2,
    fcInk: { version: 2, pen: "hard", assist: "language", unit: 1 },
  };
  vi.mocked(loadInk).mockResolvedValue({ 0: [sentence] });
  const snapshot = vi
    .spyOn(documentTools, "inkSnapshot")
    .mockResolvedValue("data:image/png;base64,full" as DataURL);
  const crop = vi
    .spyOn(ai, "cropImage")
    .mockResolvedValue("data:image/png;base64,word");
  const chat = vi
    .spyOn(ai, "chat")
    .mockResolvedValue(JSON.stringify({ ...languageStudy, term: "Force" }));
  const host = await setup("language");
  const stop = registerLanguageCommands(host.api);
  const panel = render(
    <>
      <LanguagePanel api={host.api} />
      <SelectionActions api={host.api} />
    </>,
  );
  const context = () =>
    classroomCommands.read("document") as {
      selection: string[];
      region: [number, number][];
      selectionRegion?: {
        left: number;
        top: number;
        right: number;
        bottom: number;
      };
    };
  try {
    await act(() =>
      classroomCommands.execute({
        name: "document.tool",
        args: { tool: "selection" },
      }),
    );
    host.pointer("pointerdown", 120, 108);
    host.pointer("pointermove", 200, 108);
    host.pointer("pointermove", 200, 125);
    host.pointer("pointerup", 120, 125);
    expect(context().selection).toEqual([sentence.id]);
    expect(context().selectionRegion).toEqual({
      left: 120,
      top: 108,
      right: 200,
      bottom: 125,
    });
    expect(context().region[1][0]).toBeGreaterThan(200);
    expect(chat).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.learning_card") }),
    );
    await waitFor(() => expect(chat).toHaveBeenCalledTimes(1));
    expect(snapshot).toHaveBeenCalledWith(
      [sentence],
      600,
      expect.any(Blob),
      0,
      { uncropped: true },
    );
    expect(crop).toHaveBeenCalledWith(
      "data:image/png;base64,full",
      { left: 0.12, right: 0.2, top: 108 / 600, bottom: 125 / 600 },
      expect.any(AbortSignal),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("Force");
    fireEvent.doubleClick(screen.getByRole("dialog"));
    host.pointer("pointerdown", 150, 120);
    host.pointer("pointerup", 190, 160);
    const moved = context().selectionRegion!;
    expect(moved.left).toBeCloseTo(160);
    expect(moved.top).toBeCloseTo(148);
    expect(moved.right).toBeCloseTo(240);
    expect(moved.bottom).toBeCloseTo(165);
    await act(() =>
      classroomCommands.execute({
        name: "document.select",
        args: { ids: [sentence.id] },
      }),
    );
    expect(context().selectionRegion).toBeUndefined();
  } finally {
    panel.unmount();
    stop();
    host.unmount();
  }
});

it("opens a working floating calculator without entering either scene history", async () => {
  const host = await setup();
  const calculator = render(
    <>
      <Calculator />
      <ToolWindows api={host.api} />
    </>,
  );
  try {
    await act(() => classroomCommands.execute({ name: "tools.calculator" }));
    const panel = screen.getByRole("group", {
      name: t("fcboard.calculatorUi.title"),
    });
    for (const key of ["4", "/", "2", "Enter", "+", "1", "Enter"]) {
      fireEvent.keyDown(panel, { key });
    }
    expect(within(panel).getByRole("status")).toHaveTextContent(/^3$/);
    expect(classroomCommands.read("document")).toMatchObject({ ink: [] });
    expect(host.api.getSceneElements()).toHaveLength(0);
    await act(() =>
      classroomCommands.execute({
        name: "tools.calculator",
        args: { open: false },
      }),
    );
    expect(panel).not.toBeInTheDocument();
  } finally {
    calculator.unmount();
    host.unmount();
  }
});

it("uses the same precise text and atomic drawing primitives on the active document, with separate future pen and selection styling", async () => {
  const view = await setup();
  const stop = registerCanvasCommands(view.api);
  const command = async (name: string, args: Record<string, unknown>) => {
    let result: unknown;
    await act(async () => {
      result = await classroomCommands.execute({ name, args });
    });
    return result as { ids: string[] };
  };
  const ink = () =>
    (classroomCommands.read("document") as { ink: InkStroke[] }).ink;
  try {
    const result = await command("canvas.ink", {
      strokes: [
        [
          [100, 100],
          [160, 130],
        ],
      ],
      curves: [
        [
          [180, 100],
          [210, 50],
          [230, 150],
          [260, 100],
        ],
      ],
      labels: [
        {
          text: "注释",
          position: [100, 150],
          fontSize: 28,
          presentation: "text",
        },
      ],
      select: false,
    });
    expect(ink().map((stroke) => stroke.id)).toEqual(result.ids);
    expect(ink()).toHaveLength(3);
    const label = ink().find((stroke) => stroke.text)!;
    expect(label).toMatchObject({
      text: "注释",
      points: [[100, 150]],
      fontSize: 28,
    });
    await command("canvas.text", {
      id: label.id,
      text: "修改后的任意说明",
      position: [200, 180],
      fontSize: 34,
    });
    const before = ink().find((stroke) => stroke.id === label.id)!;
    expect(before).toMatchObject({
      text: "修改后的任意说明",
      points: [[200, 180]],
      fontSize: 34,
    });
    await command("document.select", { ids: [label.id] });
    await command("canvas.style", {
      target: "pen",
      color: "#2277ee",
      width: 6,
    });
    expect(ink().find((stroke) => stroke.id === label.id)).toEqual(before);
    expect(classroomCommands.read("document")).toMatchObject({
      pen: { color: "#2277ee", penWidth: 6 },
    });
    await command("canvas.style", { target: "selection", color: "#dd3300" });
    expect(ink().find((stroke) => stroke.id === label.id)?.color).toBe(
      "#dd3300",
    );
    expect(classroomCommands.read("document")).toMatchObject({
      pen: { color: "#2277ee" },
    });
    await command("canvas.erase", { ids: [label.id] });
    expect(ink()).toHaveLength(2);
    expect(ink().every((stroke) => !stroke.text)).toBe(true);
  } finally {
    stop();
    view.unmount();
  }
});

it("uses slide previews to switch pages under the shared window controls", async () => {
  const renderPage = vi.fn(async () => ({
    ratio: 16 / 9,
    text: "",
    image: new Blob(["slide"]),
  }));
  const view = await setup(undefined, {}, 100, {
    name: "lessons.pptx",
    reader: { showThumbnails: true, render: renderPage },
  });
  const header = within(
    view.container.querySelector<HTMLElement>(".fc-office-window-header")!,
  );
  expect(header.getByText("lessons.pptx")).toBeVisible();
  expect(
    header
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    t("buttons.save"),
    t("fcboard.toggle_annotations"),
    t("fcboard.fullscreen"),
    t("fcboard.close_document"),
  ]);
  const sidebar = within(
    screen.getByRole("complementary", {
      name: t("fcboard.document_navigation"),
    }),
  );
  const second = sidebar.getByRole("button", { name: "2" });
  await waitFor(() => expect(second.querySelector("img")).toBeInTheDocument());
  expect(sidebar.getAllByRole("button").length).toBeLessThan(100);
  fireEvent.click(second);
  await waitFor(() => expect(second).toHaveAttribute("aria-current", "true"));
  expect(renderPage).toHaveBeenCalledWith(1, 192, expect.any(AbortSignal));
  expect(renderPage).toHaveBeenCalledWith(
    1,
    undefined,
    expect.any(AbortSignal),
  );
  const host = view.container.querySelector(".fc-tool-window");
  fireEvent.click(
    header.getByRole("button", { name: t("fcboard.fullscreen") }),
  );
  expect(host).toHaveAttribute("data-office-fullscreen");
  expect(screen.queryByRole("complementary")).toBeNull();
  fireEvent.click(
    header.getByRole("button", { name: t("fcboard.media_exit_fullscreen") }),
  );
  expect(host).not.toHaveAttribute("data-office-fullscreen");
  expect(screen.getByRole("button", { name: "2" })).toHaveAttribute(
    "aria-current",
    "true",
  );
});

it("uses the PDF outline hierarchy and steps across actual text occurrences", async () => {
  const box = { left: 16, top: 20, width: 8, height: 4 };
  const search = vi
    .fn()
    .mockResolvedValue([[box, { ...box, left: 24 }], [box]]);
  const renderPage = vi.fn(async () => ({
    ratio: 1000 / 600,
    text: "",
    image: new Blob(["image"]),
  }));
  const view = await setup(undefined, {}, 5, {
    name: "book.pdf",
    reader: {
      showThumbnails: true,
      outline: async () => [
        {
          title: "Chapter",
          children: [{ title: "First lesson", index: 2, children: [] }],
        },
      ],
      find: search,
      render: renderPage,
    },
  });
  const scope = within(
    screen.getByRole("complementary", {
      name: t("fcboard.document_navigation"),
    }),
  );
  const host = view.container.querySelector(".fc-tool-window");
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.fullscreen") }),
  );
  expect(host).toHaveAttribute("data-office-fullscreen");
  expect(host?.querySelector(".fc-document-window-view")).not.toHaveAttribute(
    "data-overlay-navigation",
  );
  expect(
    view.container.querySelectorAll(".fc-document-thumbnail"),
  ).toHaveLength(3);
  await waitFor(() =>
    expect(
      view.container.querySelectorAll(".fc-document-thumbnail img"),
    ).toHaveLength(3),
  );
  expect(
    view.container.querySelectorAll(
      ".fc-document-stage, .fc-document-page-neighbor",
    ).length,
  ).toBeLessThanOrEqual(3);
  expect(scope.getAllByRole("button", { pressed: false })).toHaveLength(1);
  fireEvent.click(
    scope.getByRole("button", { name: t("fcboard.document_outline") }),
  );
  await scope.findByText("Chapter");
  fireEvent.click(scope.getByRole("button", { name: "First lesson" }));
  await waitFor(() =>
    expect(scope.getByRole("button", { name: "First lesson" })).toHaveAttribute(
      "aria-current",
      "location",
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: t("fcboard.search") }));
  fireEvent.change(screen.getByRole("textbox", { name: t("fcboard.search") }), {
    target: { value: "Example" },
  });
  fireEvent.click(
    screen.getByRole("checkbox", { name: t("fcboard.document_match_case") }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: t("fcboard.document_whole_words") }),
  );
  fireEvent.click(
    screen.getByRole("checkbox", { name: t("fcboard.document_highlight_all") }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.document_next_match") }),
  );
  await waitFor(() => {
    expect(search).toHaveBeenCalledWith(2, "Example", expect.any(AbortSignal), {
      matchCase: true,
      wholeWords: true,
    });
    expect(
      view.container.querySelectorAll(".fc-document-search-hit"),
    ).toHaveLength(2);
  });
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.document_next_match") }),
  );
  await waitFor(() =>
    expect(
      view.container.querySelectorAll(".fc-document-search-hit"),
    ).toHaveLength(1),
  );
  expect(await screen.findByText("6 / 10")).toBeVisible();
  expect(search.mock.calls.map(([index]) => index).sort()).toEqual([
    0, 1, 2, 3, 4,
  ]);
  const zoom = screen.getByRole("button", {
    name: t("buttons.zoomIn"),
  });
  fireEvent.click(zoom);
  const choices = within(
    screen.getByRole("listbox", { name: t("buttons.zoomIn") }),
  );
  fireEvent.click(choices.getByRole("option", { name: "200%" }));
  expect(zoom).toHaveTextContent("200%");
  expect(zoom).toHaveAttribute("aria-expanded", "false");
});
