import { act } from "@testing-library/react";
import { convertToFcboardElements } from "@fcboard/fcboard";
import { getCommonBounds, newFreeDrawElement } from "@fcboard/element";
import { pointFrom } from "@fcboard/math";

import type { DataURL, FcboardImperativeAPI } from "@fcboard/fcboard/types";

import type { FcboardElement } from "@fcboard/element/types";

import { observeInkAssistance } from "./inkAssistance";
import { saveSettings, defaults } from "./settings";
import * as ai from "./ai";
import * as ocr from "./ocr";
import * as localTranslation from "./localTranslation";
import { classroomCommands } from "./commands";
import { validatedPlot } from "./mathPlotNotation";
import { drawPlot } from "./boardPlot";
import { handwritingText } from "./handwriting";
import {
  insertionDefaults,
  renderInsertion,
  readInsertions,
} from "./insertObjects";
import { sceneAPI } from "./test/scene";
import { boardWritingParts, insertionWritingTargets } from "./insertionWriting";
import { contentViewport } from "./board";

it("grows a table cell around its raw handwriting without invoking recognition", async () => {
  const base = sceneAPI();
  await renderInsertion(base, insertionDefaults("table", { x: 100, y: 100 }));
  const background = base
    .getSceneElements()
    .filter((element) => element.customData?.fcInsertion);
  const { api, ink, draw } = setup();
  const source = newFreeDrawElement({
    type: "freedraw",
    x: 205,
    y: 145,
    points: [pointFrom(0, 0), pointFrom(105, 55)],
    strokeColor: ink.strokeColor,
    simulatePressure: true,
  });
  const recognize = vi.spyOn(ocr, "recognizeHandwriting");
  const release = observeInkAssistance(api, vi.fn(), vi.fn());
  try {
    draw([...background, source]);
    expect(
      api.getSceneElements().find((element) => element.id === source.id),
    ).toMatchObject({
      type: "freedraw",
      x: source.x,
      y: source.y,
      points: source.points,
    });
    expect(readInsertions(api)[0].columnWidths).toEqual([230, 120, 120]);
    expect(readInsertions(api)[0].rowHeights).toEqual([120, 60, 60]);
    expect(recognize).not.toHaveBeenCalled();
    expect(api.updateScene).toHaveBeenCalledTimes(1);
  } finally {
    release();
  }
});

it.each(["fourline", "mindmap"] as const)(
  "applies the fixed four-line boundary or expands a mind-map node for %s",
  async (kind) => {
    const base = sceneAPI();
    await renderInsertion(base, {
      ...insertionDefaults(kind, { x: 100, y: 100 }),
      width: 160,
      height: 72,
      ...(kind === "mindmap" && { nodeSize: { width: 160, height: 72 } }),
    });
    const background = base
      .getSceneElements()
      .map((element) =>
        element.type === "rectangle"
          ? { ...element, backgroundColor: "#ffe680" }
          : element,
      );
    const target = insertionWritingTargets(boardWritingParts(background))[0];
    const { api, draw } = setup();
    const recognize = vi.spyOn(ocr, "recognizeHandwriting");
    const viewport = contentViewport(api);
    const stroke = (x: number, y: number, dx: number, dy: number) =>
      newFreeDrawElement({
        type: "freedraw",
        x,
        y,
        points: [pointFrom(0, 0), pointFrom(dx, dy)],
        strokeWidth: 3,
        simulatePressure: true,
      });
    vi.useFakeTimers();
    const release = observeInkAssistance(api, vi.fn(), vi.fn());
    try {
      const inside = stroke(
        target.x + 20,
        target.y + 20,
        target.width - 18,
        target.height - 17,
      );
      draw([...background, inside]);
      const grown = insertionWritingTargets(
        boardWritingParts(api.getSceneElements()),
      ).find((item) => item.key === target.key)!;
      if (kind === "fourline") {
        expect(grown.width).toBe(target.width);
        expect(grown.height).toBe(target.height);
        expect(grown.fill).toBe("#ffe680");
        const valid = stroke(target.x + 10, target.y + 10, 18, 8);
        draw([...api.getSceneElements(), valid]);
        expect(
          api.getSceneElements().find(({ id }) => id === valid.id),
        ).toMatchObject({
          customData: { fcInsertion: { inkCell: target.index } },
        });
        expect(
          api.getSceneElements().find(({ id }) => id === inside.id)?.customData
            ?.fcInsertion,
        ).toBeUndefined();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1700);
        });
        expect(recognize).not.toHaveBeenCalled();
        return;
      }
      expect(grown.width).toBeCloseTo(target.width + 5);
      expect(grown.height).toBeCloseTo(target.height + 6);
      expect(grown.fill).toBe("#ffe680");
      expect(
        api.getSceneElements().find(({ id }) => id === inside.id),
      ).toMatchObject({
        x: inside.x,
        y: inside.y,
        customData: { fcInsertion: { inkCell: target.index } },
      });
      const outside = stroke(
        grown.x + 20,
        grown.y + 20,
        (viewport.right - viewport.left) / 5,
        0,
      );
      draw([...api.getSceneElements(), outside]);
      expect(
        api.getSceneElements().find(({ id }) => id === outside.id)?.customData
          ?.fcInsertion,
      ).toMatchObject({ inkCell: target.index });
      const expanded = insertionWritingTargets(
        boardWritingParts(api.getSceneElements()),
      ).find((item) => item.key === target.key)!;
      expect(expanded.width).toBeGreaterThan(grown.width);
      expect(expanded.height).toBe(grown.height);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1700);
      });
      expect(recognize).not.toHaveBeenCalled();
    } finally {
      release();
    }
  },
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

const setup = (
  mode?: "text" | "shape" | "function" | "calculation" | "magic" | "language",
  cursorButton: "up" | "down" = "up",
) => {
  let scene: readonly FcboardElement[] = [];
  let refresh = () => {};
  let commit: Parameters<FcboardImperativeAPI["onInkCommit"]>[0] = () => {};
  const api = {
    getSceneElements: () => scene,
    getAppState: () => ({
      scrollX: 0,
      scrollY: 0,
      width: 1600,
      height: 900,
      zoom: { value: 1 },
      currentItemInkAssist: mode,
      cursorButton,
      activeTool: { type: "freedraw" },
      selectedElementIds: {},
    }),
    onChange: (callback: () => void) => {
      refresh = callback;
      return () => {};
    },
    onInkCommit: (callback: typeof commit) => {
      commit = callback;
      return () => {
        commit = () => {};
      };
    },
    addFiles: vi.fn(),
    updateScene: vi.fn((update) => {
      scene = update.elements;
      refresh();
    }),
  } as unknown as FcboardImperativeAPI;
  const ink = newFreeDrawElement({
    type: "freedraw",
    x: 100,
    y: 100,
    points:
      mode === "shape"
        ? [
            [0, 0],
            [100, 20],
            [40, 100],
            [30, 30],
            [0, 0],
          ].map(([x, y]) => pointFrom(x, y))
        : [pointFrom(0, 0), pointFrom(100, 60)],
    strokeColor: "#ff0000",
    simulatePressure: true,
    customData: { fcInk: { version: 2, pen: "hard", assist: mode } },
  });
  vi.spyOn(ai, "boardContext").mockResolvedValue({
    elements: [ink],
    text: "",
    image:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==" as DataURL,
  });
  saveSettings(
    { ...defaults, model: "mock-vision", apiKey: "mock-key" },
    false,
  );
  return {
    api,
    ink,
    draw: (elements: readonly FcboardElement[] = [ink]) => {
      scene = elements;
      const stroke = elements.at(-1);
      if (stroke?.type === "freedraw") {
        commit(stroke);
      }
      refresh();
    },
    append: (x = 240) => {
      const next = { ...ink, id: "second-stroke", x };
      scene = [...scene, next];
      commit(next);
      refresh();
    },
    erase: () => {
      scene = [];
      refresh();
    },
  };
};

it.each(["mindmap", "fourline"] as const)(
  "recognizes text-pen ink inside the %s object and preserves neighboring notes",
  async (kind) => {
    const base = sceneAPI();
    await renderInsertion(base, insertionDefaults(kind, { x: 100, y: 100 }));
    const background = base
      .getSceneElements()
      .filter((element) => element.customData?.fcInsertion);
    const body = background.find((element) => element.type === "rectangle")!;
    vi.useFakeTimers();
    const { api, ink, draw } = setup("text");
    const handwriting = { ...ink, x: body.x + 12, y: body.y + 12 };
    const note = {
      ...ink,
      id: "neighboring-note",
      customData: undefined,
      x: body.x - 400,
      y: body.y - 200,
    };
    const recognize = vi
      .spyOn(ocr, "recognizeHandwriting")
      .mockResolvedValue("Hello");
    const error = vi.fn();
    const release = observeInkAssistance(api, vi.fn(), error);
    try {
      draw([...background, note, handwriting]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1610);
      });
      expect(recognize).toHaveBeenCalledTimes(1);
      expect(recognize.mock.calls[0][5]).toHaveLength(1);
      expect(recognize.mock.calls[0][6]).toBeUndefined();
      expect(
        api.getSceneElements().some((element) => element.id === handwriting.id),
      ).toBe(false);
      expect(
        api.getSceneElements().some((element) => element.id === note.id),
      ).toBe(true);
      const text = api
        .getSceneElements()
        .find((element) => element.type === "text")!;
      expect(text.strokeColor).toBe(ink.strokeColor);
      expect(text.groupIds).toEqual(body.groupIds);
      expect(
        readInsertions(api)[0][kind === "fourline" ? "text" : "outline"],
      ).toContain("Hello");
      expect(error).not.toHaveBeenCalled();
    } finally {
      release();
    }
  },
);

it("preserves text-pen handwriting when its target is removed during recognition", async () => {
  const base = sceneAPI();
  await renderInsertion(
    base,
    insertionDefaults("fourline", { x: 100, y: 100 }),
  );
  const background = base
    .getSceneElements()
    .filter((element) => element.customData?.fcInsertion);
  const body = background.find((element) => element.type === "rectangle")!;
  vi.useFakeTimers();
  const { api, ink, draw } = setup("text");
  const source = { ...ink, x: body.x + 12, y: body.y + 12 };
  let finish!: (text: string) => void;
  vi.spyOn(ocr, "recognizeHandwriting").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const release = observeInkAssistance(api, vi.fn(), vi.fn());
  try {
    draw([...background, source]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1610);
    });
    draw([source]);
    await act(async () => finish("Outdated"));
    expect(api.getSceneElements()).toEqual([source]);
  } finally {
    release();
  }
});

it.each(["text", "shape"] as const)(
  "keeps %s pen ink until a validated result is ready",
  async (mode) => {
    vi.useFakeTimers();
    const { api, ink, draw } = setup(mode);
    const cloud = vi.spyOn(ai, "chat");
    let finish!: (value: string) => void;
    const recognizer = vi.spyOn(ocr, "recognizeHandwriting").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const error = vi.fn();
    const stop = observeInkAssistance(api, () => {}, error);
    try {
      draw();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      if (mode === "text") {
        expect(api.getSceneElements()).toEqual([ink]);
        expect(recognizer).toHaveBeenCalledTimes(1);
        await act(async () => finish("牛顿定律"));
      }
      expect(cloud).not.toHaveBeenCalled();
      expect(error.mock.calls).toEqual([]);
      expect(api.getSceneElements()).toHaveLength(1);
      expect(api.getSceneElements()[0].type).toBe(
        mode === "text" ? "text" : "line",
      );
      expect(api.getSceneElements()[0].strokeColor).toBe("#ff0000");
      expect(api.updateScene).toHaveBeenCalledTimes(1);
      expect(error).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  },
);

it("uses one fitted font size when the user continues a text line after a long pause", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("text");
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValueOnce("First")
    .mockResolvedValueOnce("second")
    .mockResolvedValueOnce("Separate row");
  const error = vi.fn();
  const release = observeInkAssistance(api, vi.fn(), error);
  const text = () =>
    api.getSceneElements().filter((element) => element.type === "text");
  try {
    draw();
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(recognize).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(400));
    const first = text()[0];
    expect(first.text).toBe("First");

    const next = {
      ...newFreeDrawElement({
        ...ink,
        x: 215,
        y: 118,
        width: 52,
        height: 24,
        points: [pointFrom(0, 0), pointFrom(52, 24)],
      }),
      id: "next-part",
    };
    draw([...api.getSceneElements(), next]);
    await act(async () => vi.advanceTimersByTimeAsync(1600));
    const [matched, continued] = text();
    expect(matched.id).toBe(first.id);
    expect(continued.text).toBe("second");
    expect(matched.fontSize).toBe(continued.fontSize);
    expect(matched.fontSize).toBeLessThan(first.fontSize);
    const [, top, , bottom] = getCommonBounds([next]);
    expect(continued.height).toBeLessThanOrEqual(bottom - top + 0.01);

    const separate = { ...ink, id: "another-row", x: 100, y: 300 };
    draw([...api.getSceneElements(), separate]);
    await act(async () => vi.advanceTimersByTimeAsync(1600));
    expect(text()[0]).toBe(matched);
    expect(text()[1]).toBe(continued);
    expect(text()[2].text).toBe("Separate row");
    expect(error).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

it("discards a late recognition after the user erases its source", async () => {
  vi.useFakeTimers();
  const { api, draw, erase } = setup("text");
  let finish!: (value: string) => void;
  vi.spyOn(ocr, "recognizeHandwriting").mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const stop = observeInkAssistance(
    api,
    () => {},
    () => {},
  );
  try {
    draw();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    erase();
    await act(async () => {
      finish("迟到结果");
    });
    expect(api.getSceneElements()).toHaveLength(0);
    expect(api.updateScene).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("uses the mode saved on the contact's ink rather than the other pen's selected profile", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("text");
  ink.customData!.fcInk.assist = "calculation";
  let finish!: (text: string) => void;
  const recognize = vi.spyOn(ocr, "recognizeHandwriting").mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const stop = observeInkAssistance(
    api,
    () => {},
    () => {},
  );
  try {
    draw();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1999);
    });
    expect(recognize).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(recognize.mock.calls[0][3]).toBe("math");
    const accepts = recognize.mock.calls[0][4]!;
    expect(await accepts("7")).toBe(false);
    expect(await accepts("i")).toBe(false);
    expect(await accepts("6+7=")).toBe(true);
    expect(await accepts("65×3+12=")).toBe(true);
    expect(api.getSceneElements()).toEqual([ink]);
    await act(async () => {
      finish("1+1=");
      await vi.advanceTimersByTimeAsync(350);
    });
    expect(
      handwritingText(
        api.getSceneElements().filter((element) => element.id !== ink.id),
      ),
    ).toEqual(["2"]);
  } finally {
    stop();
  }
});

it("never starts automatic conversion on the hidden board while courseware is visible", async () => {
  vi.useFakeTimers();
  const { api, draw } = setup("text");
  const recognize = vi.spyOn(ocr, "recognizeHandwriting");
  const document = classroomCommands.register(
    "document.draw",
    "@internal",
    () => {},
  );
  const stop = observeInkAssistance(
    api,
    () => {},
    () => {},
  );
  try {
    draw();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(recognize).not.toHaveBeenCalled();
    expect(api.updateScene).not.toHaveBeenCalled();
  } finally {
    stop();
    document();
  }
});

it("keeps the early answer visible when a continued expression fails recognition", async () => {
  vi.useFakeTimers();
  const { api, draw, append } = setup("calculation");
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValueOnce("1+1")
    .mockRejectedValue(new Error("unavailable"));
  const stop = observeInkAssistance(api, vi.fn(), vi.fn());
  try {
    draw();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(handwritingText(api.getSceneElements())).toEqual(["2"]);
    append(209);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(recognize).toHaveBeenCalledTimes(2);
    expect(recognize.mock.calls[1][5]).toHaveLength(2);
    expect(handwritingText(api.getSceneElements())).toEqual(["2"]);
  } finally {
    stop();
  }
});

it.each([
  ["function", "up"],
  ["function", "down"],
  ["calculation", "up"],
  ["calculation", "down"],
] as const)(
  "runs the %s pen locally with cursor %s without switching tools or opening AI",
  async (mode, cursorButton) => {
    vi.useFakeTimers();
    const { api, ink, draw, append } = setup(mode, cursorButton);
    saveSettings({ ...defaults, apiKey: "", model: "" }, false);
    vi.spyOn(ocr, "recognizeHandwriting").mockResolvedValue(
      mode === "function" ? "y=x^2" : "0.1+0.2",
    );
    const cloud = vi.spyOn(ai, "chat");
    const route = vi.fn((args) =>
      drawPlot(api, validatedPlot(args), { x: 500, y: 420 }),
    );
    const unregister = classroomCommands.register("math.plot", "test", route);
    const error = vi.fn();
    const stop = observeInkAssistance(api, () => {}, error);
    try {
      draw();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      const result = api
        .getSceneElements()
        .filter((element) => element.id !== ink.id);
      expect(result.length).toBeGreaterThan(0);
      expect(api.getSceneElements()).toContain(ink);
      expect(cloud).not.toHaveBeenCalled();
      expect(ai.boardContext).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
      if (mode === "function") {
        expect(route).toHaveBeenCalledWith(
          expect.objectContaining({ expression: "x^2", quiet: true }),
        );
        expect(result.every((element) => element.customData?.fcPlot)).toBe(
          true,
        );
      } else {
        expect(handwritingText(result)).toEqual(["0.3"]);
      }
      append();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      // Previously handled ink is not submitted again as part of the next formula.
      expect(ocr.recognizeHandwriting).toHaveBeenLastCalledWith(
        expect.any(Function),
        expect.any(AbortSignal),
        expect.any(Function),
        "math",
        expect.any(Function),
        expect.any(Array),
        "en-US",
        false,
        { width: 100, height: 60 },
        mode,
      );
      expect(vi.mocked(ocr.recognizeHandwriting).mock.calls[1][5]).toHaveLength(
        1,
      );
    } finally {
      stop();
      unregister();
    }
  },
);

it.each(["12\nx3\n----", "12x3"])(
  "writes %s below the real vertical bar without an AI token",
  async (text) => {
    vi.useFakeTimers();
    const { api, ink, draw } = setup("calculation");
    saveSettings({ ...defaults, apiKey: "", model: "" }, false);
    vi.spyOn(ocr, "recognizeHandwriting").mockResolvedValue(text);
    const cloud = vi.spyOn(ai, "chat");
    const source = [
      [
        [100, 100],
        [180, 140],
      ],
      [
        [110, 170],
        [180, 210],
      ],
      [
        [80, 225],
        [200, 225],
      ],
    ].map((points) =>
      newFreeDrawElement({
        ...ink,
        x: points[0][0],
        y: points[0][1],
        points: points.map(([x, y]) =>
          pointFrom(x - points[0][0], y - points[0][1]),
        ),
      }),
    );
    const errors = vi.fn();
    const release = observeInkAssistance(api, vi.fn(), errors);
    try {
      draw(source);
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      const result = api
        .getSceneElements()
        .filter((element) => !source.some((input) => input.id === element.id));
      expect(handwritingText(result)).toEqual(["36"]);
      const bounds = getCommonBounds(result);
      expect(bounds[1]).toBeGreaterThan(225);
      expect(bounds[2]).toBeCloseTo(200);
      expect(cloud).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
      expect(
        source.every((input) =>
          api.getSceneElements().some((element) => element === input),
        ),
      ).toBe(true);
    } finally {
      release();
    }
  },
);

it("keeps the original calculation strokes after an evaluation failure", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("calculation");
  saveSettings({ ...defaults, apiKey: "", model: "" }, false);
  vi.spyOn(ocr, "recognizeHandwriting").mockResolvedValue("1/0=");
  const error = vi.fn();
  const stop = observeInkAssistance(api, vi.fn(), error);
  try {
    draw();
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(error).not.toHaveBeenCalled();
    expect(api.updateScene).not.toHaveBeenCalled();
    expect(api.getSceneElements()).toEqual([ink]);
  } finally {
    stop();
  }
});

it("draws a committed function after switching from the function pen to the eraser", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("function");
  let state = api.getAppState();
  vi.spyOn(api, "getAppState").mockImplementation(() => state);
  vi.spyOn(ocr, "recognizeHandwriting").mockResolvedValue("y=x^2");
  const route = vi.fn((args) =>
    drawPlot(api, validatedPlot(args), { x: 500, y: 420 }),
  );
  const unregister = classroomCommands.register("math.plot", "test", route);
  const error = vi.fn();
  const stop = observeInkAssistance(api, vi.fn(), error);
  try {
    draw();
    state = {
      ...state,
      activeTool: { ...state.activeTool, type: "eraser", customType: null },
    };
    api.updateScene({ elements: api.getSceneElements() });
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(api.getSceneElements()).toContain(ink);
    expect(
      api.getSceneElements().some((element) => element.customData?.fcPlot),
    ).toBe(true);
    expect(api.getAppState().activeTool.type).toBe("eraser");
    expect(error).not.toHaveBeenCalled();
  } finally {
    stop();
    unregister();
  }
});

it("preserves unreadable function ink quietly and discards late math after erasing", async () => {
  vi.useFakeTimers();
  const { api, ink, draw, erase } = setup("function");
  saveSettings({ ...defaults, apiKey: "", model: "" }, false);
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValue("y=unknown(x)");
  const error = vi.fn();
  const stop = observeInkAssistance(api, () => {}, error);
  try {
    draw();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(api.getSceneElements()).toEqual([ink]);
    expect(api.updateScene).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    erase();
    let finish!: (value: string) => void;
    recognize.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    // A new observer represents a fresh drawing session after the invalid source was removed.
    stop();
    const fresh = observeInkAssistance(api, () => {}, error);
    draw();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    erase();
    await act(async () => {
      finish("y=x^2");
    });
    expect(api.updateScene).not.toHaveBeenCalled();
    fresh();
  } finally {
    stop();
  }
});

it("keeps a normally written multi-stroke character intact until the last pen lift has settled", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("text");
  const bars = [100, 140, 180].map((y, index) => ({
    ...newFreeDrawElement({
      ...ink,
      type: "freedraw",
      x: 100,
      y,
      points: [pointFrom(0, 0), pointFrom(100, 0)],
    }),
    id: `bar-${index}`,
  }));
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValue("三");
  const stop = observeInkAssistance(api, vi.fn(), vi.fn());
  try {
    for (let index = 0; index < bars.length; index++) {
      draw(bars.slice(0, index + 1));
      await act(async () => vi.advanceTimersByTimeAsync(950));
      expect(api.getSceneElements()).toEqual(bars.slice(0, index + 1));
      expect(recognize).not.toHaveBeenCalled();
    }
    await act(async () => vi.advanceTimersByTimeAsync(650));
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(recognize.mock.calls[0][5]).toHaveLength(3);
    expect(api.getSceneElements()).toHaveLength(1);
    expect(api.getSceneElements()[0]).toMatchObject({
      type: "text",
      originalText: "三",
      customData: { fcRecognizedSource: bars.map((stroke) => stroke.id) },
    });
  } finally {
    stop();
  }
});

it("retries the whole unfinished word when new ink cancels a pending text recognition", async () => {
  vi.useFakeTimers();
  const { api, ink, draw, append } = setup("text");
  const complete: ((text: string) => void)[] = [];
  const recognizer = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockImplementation(() => new Promise((resolve) => complete.push(resolve)));
  const stop = observeInkAssistance(api, () => {}, vi.fn());
  try {
    draw();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    append();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(recognizer).toHaveBeenCalledTimes(2);
    expect(recognizer.mock.calls[0][1].aborted).toBe(true);
    expect(recognizer.mock.calls[1][5]).toHaveLength(2);
    expect(ai.boardContext).not.toHaveBeenCalled();
    expect(api.getSceneElements()).toHaveLength(2);
    await act(async () => {
      complete[0]("旧识别");
      complete[1]("完整词语");
    });
    expect(api.getSceneElements()).toHaveLength(1);
    const result = api.getSceneElements()[0];
    expect(result.type === "text" && result.text).toBe("完整词语");
    expect(result.customData?.fcRecognizedSource).toEqual([
      ink.id,
      "second-stroke",
    ]);
  } finally {
    stop();
  }
});

it.each(
  (["function", "calculation"] as const).flatMap((mode) =>
    ["next row", "same row"].map((placement) => ({ mode, placement })),
  ),
)(
  "keeps a later $mode request in the $placement running while an earlier region fails",
  async ({ mode, placement }) => {
    vi.useFakeTimers();
    const { api, ink, draw } = setup(mode);
    saveSettings({ ...defaults, apiKey: "" }, false);
    let failFirst!: (error: Error) => void;
    let firstSignal!: AbortSignal;
    const recognize = vi
      .spyOn(ocr, "recognizeHandwriting")
      .mockImplementationOnce((_capture, signal) => {
        firstSignal = signal;
        return new Promise<string>((_resolve, reject) => {
          failFirst = reject;
        });
      })
      .mockResolvedValue(mode === "function" ? "fx=1/x^2+x" : "6/3=");
    const plot = vi.fn();
    const releasePlot = classroomCommands.register("math.plot", "Plot", plot);
    const busy = vi.fn();
    const release = observeInkAssistance(api, busy, vi.fn());
    try {
      draw([ink]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      const second = {
        ...ink,
        id: "independent-region",
        ...(placement === "same row" ? { x: 240 } : { y: 500 }),
      };
      draw([ink, second]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(recognize).toHaveBeenCalledTimes(2);
      expect(firstSignal.aborted).toBe(false);
      if (mode === "function") {
        expect(plot).toHaveBeenCalledTimes(1);
      } else {
        expect(handwritingText(api.getSceneElements()).join(" ")).toContain(
          "2",
        );
      }
      failFirst(new Error("first region unreadable"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(
        api.getSceneElements().some((element) => element.id === ink.id),
      ).toBe(true);
      expect(busy).toHaveBeenLastCalledWith(false);
    } finally {
      release();
      releasePlot();
    }
  },
);

it("starts every independent region in one native batch before any recognition finishes", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("text");
  const complete: ((value: string) => void)[] = [];
  const recognize = vi.spyOn(ocr, "recognizeHandwriting").mockImplementation(
    () =>
      new Promise((resolve) => {
        complete.push(resolve);
      }),
  );
  const errors = vi.fn();
  const release = observeInkAssistance(api, vi.fn(), errors);
  const sources = [100, 500, 900].map((x, index) => ({
    ...ink,
    id: `parallel-${index}`,
    x,
  }));
  try {
    draw(sources);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(recognize).toHaveBeenCalledTimes(3);
    expect(recognize.mock.calls.map((call) => call[5]?.length)).toEqual([
      1, 1, 1,
    ]);
    expect(api.updateScene).not.toHaveBeenCalled();
    await act(async () => {
      complete.forEach((finish, index) => finish(`word${index}`));
    });
    expect(
      api.getSceneElements().filter((element) => element.type === "text"),
    ).toHaveLength(3);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

it("measures three triangle corners from one batch without serial OCR work or losing earlier marks", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("shape");
  const triangle = convertToFcboardElements([
    {
      type: "line",
      x: 100,
      y: 100,
      points: [
        pointFrom(0, 0),
        pointFrom(200, 0),
        pointFrom(0, 200),
        pointFrom(0, 0),
      ],
      customData: { fcRecognizedSource: ["source-triangle"] },
    },
  ])[0];
  draw([triangle]);
  const vertices = [
    [100, 100, 0, Math.PI / 2],
    [300, 100, Math.PI, -Math.PI / 4],
    [100, 300, -Math.PI / 4, -Math.PI / 4],
  ];
  const marks = vertices.map(([x, y, start, sweep]) =>
    newFreeDrawElement({
      type: "freedraw",
      simulatePressure: ink.simulatePressure,
      strokeColor: ink.strokeColor,
      strokeWidth: ink.strokeWidth,
      customData: ink.customData,
      x,
      y,
      points: Array.from({ length: 20 }, (_, i) =>
        pointFrom(
          20 * Math.cos(start + (sweep * i) / 19),
          20 * Math.sin(start + (sweep * i) / 19),
        ),
      ),
    }),
  );
  const recognize = vi.spyOn(ocr, "recognizeHandwriting");
  const errors = vi.fn();
  const release = observeInkAssistance(api, vi.fn(), errors);
  try {
    draw([triangle, ...marks]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const labels = api
      .getSceneElements()
      .filter(
        (element) =>
          element.type === "text" &&
          element.customData?.fcAngleTarget === triangle.id,
      );
    expect(
      labels
        .map((element) => (element.type === "text" ? element.text : ""))
        .sort(),
    ).toEqual(["45°", "45°", "90°"]);
    for (const mark of marks) {
      expect(
        api.getSceneElements().find((element) => element.id === mark.id),
      ).toMatchObject({
        type: "freedraw",
        points: mark.points,
      });
    }
    expect(recognize).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

it("translates committed language ink while a WebView pointer remains down", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("language", "down");
  saveSettings({ ...defaults, apiKey: "" }, false);
  vi.spyOn(ocr, "recognizeHandwriting").mockResolvedValue("hello");
  const translate = vi
    .spyOn(localTranslation, "translateLocally")
    .mockResolvedValue({ language: "en", translation: "你好" });
  const error = vi.fn();
  const stop = observeInkAssistance(api, vi.fn(), error);
  try {
    draw();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(translate).toHaveBeenCalledTimes(1);
    expect(
      api
        .getSceneElements()
        .filter((element) => element.type === "text")
        .map((element) => element.text),
    ).toContain("你好");
    expect(
      api.getSceneElements().find((element) => element.id === ink.id)
        ?.customData?.fcLanguage?.study?.translation,
    ).toBe("你好");
    expect(error).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("recomputes a longer sum when writing resumes after a provisional answer", async () => {
  vi.useFakeTimers();
  const { api, draw, append, ink } = setup("calculation");
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValueOnce("23+4")
    .mockResolvedValue("23+4+4=");
  const errors = vi.fn();
  const stop = observeInkAssistance(api, vi.fn(), errors);
  try {
    draw();
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(handwritingText(api.getSceneElements())).toEqual(["27"]);
    append(209);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(recognize.mock.calls[1][5]).toHaveLength(2);
    expect(handwritingText(api.getSceneElements())).toEqual(["31"]);
    expect(
      api.getSceneElements().some((element) => element.id === ink.id),
    ).toBe(true);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("replaces a provisional function graph when another stroke extends the expression", async () => {
  vi.useFakeTimers();
  const { api, draw, append } = setup("function");
  vi.spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValueOnce("y=x")
    .mockResolvedValueOnce("y=x+1");
  const route = vi.fn((args) => ({
    ids: drawPlot(api, validatedPlot(args), { x: 500, y: 420 }),
  }));
  const unregister = classroomCommands.register("math.plot", "test", route);
  const stop = observeInkAssistance(api, vi.fn(), vi.fn());
  try {
    draw();
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    const first = new Set(route.mock.results[0].value.ids);
    expect(first.size).toBeGreaterThan(0);
    append(209);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(route.mock.calls.map(([args]) => args.expression)).toEqual([
      "x",
      "x+1",
    ]);
    expect(api.getSceneElements().some((item) => first.has(item.id))).toBe(
      false,
    );
  } finally {
    stop();
    unregister();
  }
});

it("recognizes separate adjacent functions before a switch to the calculation pen and commits them out of order", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("function");
  let state = api.getAppState();
  vi.spyOn(api, "getAppState").mockImplementation(() => state);
  const complete = new Map<number, (value: string) => void>();
  const recognize = vi.spyOn(ocr, "recognizeHandwriting").mockImplementation(
    async (_image, _signal, _progress, _kind, _accept, strokes) =>
      new Promise((resolve) => {
        complete.set(strokes![0][0][0], resolve);
      }),
  );
  const plot = vi.fn((args) => ({
    ids: drawPlot(api, validatedPlot(args), { x: 500, y: 420 }),
  }));
  const unregister = classroomCommands.register("math.plot", "test", plot);
  const error = vi.fn();
  const stop = observeInkAssistance(api, vi.fn(), error);
  const second = { ...ink, id: "other-function", x: 240 };
  try {
    draw([ink]);
    await act(async () => vi.advanceTimersByTimeAsync(100));
    draw([ink, second]);
    state = { ...state, currentItemInkAssist: "calculation" };
    api.updateScene({ elements: api.getSceneElements() });
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(recognize.mock.calls.map((call) => call[5]?.length)).toEqual([1, 1]);
    expect([...complete.keys()].sort()).toEqual([100, 240]);

    await act(async () => complete.get(240)!("y=2x"));
    expect(plot).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceIds: [second.id],
      }),
    );
    expect(plot).toHaveBeenCalledTimes(1);
    await act(async () => complete.get(100)!("y=x"));
    expect(plot).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceIds: [ink.id],
      }),
    );
    expect(plot).toHaveBeenCalledTimes(2);
    expect(api.getAppState().currentItemInkAssist).toBe("calculation");
    expect(error).not.toHaveBeenCalled();
  } finally {
    stop();
    unregister();
  }
});

it("finishes committed translation after switching pens and then releases its model", async () => {
  vi.useFakeTimers();
  const { api, ink, draw } = setup("language");
  let state = api.getAppState();
  vi.spyOn(api, "getAppState").mockImplementation(() => state);
  const prepare = vi
    .spyOn(localTranslation, "prepareLocalTranslation")
    .mockResolvedValue(undefined);
  const release = vi
    .spyOn(localTranslation, "releaseLocalTranslation")
    .mockResolvedValue(undefined);
  vi.spyOn(ocr, "recognizeHandwriting").mockResolvedValue("hello");
  let finish!: (value: { language: string; translation: string }) => void;
  const translate = vi
    .spyOn(localTranslation, "translateLocally")
    .mockImplementation(
      async () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  const stop = observeInkAssistance(api, vi.fn(), vi.fn());
  try {
    draw();
    state = { ...state, currentItemInkAssist: "calculation" };
    api.updateScene({ elements: api.getSceneElements() });
    await act(async () => vi.advanceTimersByTimeAsync(3000));

    expect(translate).toHaveBeenCalledTimes(1);
    expect(translate.mock.calls[0][2].aborted).toBe(false);
    expect(prepare.mock.calls[0][1].aborted).toBe(false);
    expect(release).not.toHaveBeenCalled();

    await act(async () => finish({ language: "en", translation: "你好" }));
    expect(
      api
        .getSceneElements()
        .some((item) => item.type === "text" && item.text === "你好"),
    ).toBe(true);
    expect(
      api.getSceneElements().find((item) => item.id === ink.id)?.customData
        ?.fcLanguage?.source,
    ).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});
