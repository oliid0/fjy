import { useState } from "react";
import {
  Fcboard,
  CaptureUpdateAction,
  convertToFcboardElements,
} from "@fcboard/fcboard";
import {
  getCommonBounds,
  newElementWith,
  newFreeDrawElement,
} from "@fcboard/element";
import { pointFrom } from "@fcboard/math";
import { t } from "@fcboard/fcboard/i18n";
import { Keyboard } from "@fcboard/fcboard/tests/helpers/ui";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
} from "@fcboard/fcboard/tests/test-utils";

import type { FcboardImperativeAPI, DataURL } from "@fcboard/fcboard/types";
import type { FcboardElement } from "@fcboard/element/types";

import { BoardSwitcher } from "./BoardSwitcher";
import { classroomCommands } from "./commands";
import { contentViewport, insertText } from "./board";
import { drawPlot } from "./boardPlot";
import { insertImageResult } from "./imageGeneration";
import { validatedPlot } from "./mathPlotNotation";
import { hasResultPages, writeResultPage } from "./resultPages";

import type { Workspace } from "./boards";

const persistence = vi.hoisted(() => ({ save: vi.fn() }));
vi.mock("./boards", async (original) => {
  const actual = await original<typeof import("./boards")>();
  return {
    ...actual,
    BoardBook: class extends actual.BoardBook {
      constructor(
        api: FcboardImperativeAPI,
        failure: (error: unknown) => void,
      ) {
        super(api, failure, async () => undefined, persistence.save);
      }
    },
  };
});

let api: FcboardImperativeAPI;
beforeEach(async () => {
  persistence.save.mockReset().mockResolvedValue(undefined);
  const Harness = () => {
    const [current, setCurrent] = useState<FcboardImperativeAPI>();
    return (
      <Fcboard
        handleKeyboardGlobally
        UIOptions={{ unifiedToolbar: true }}
        onFcboardAPI={(value) => {
          api = value;
          setCurrent(value);
        }}
      >
        {current && <BoardSwitcher api={current} />}
      </Fcboard>
    );
  };
  await render(<Harness />);
  await waitFor(() => expect(hasResultPages(api)).toBe(true));
});
afterEach(() => vi.restoreAllMocks());

const pages = async () =>
  (await classroomCommands.execute({ name: "board.pages" })) as Workspace;
const fill = (count = 1) => {
  const view = contentViewport(api);
  const source = Array.from({ length: count }, (_, index) =>
    newFreeDrawElement({
      type: "freedraw",
      x: view.left + 80 + index * 200,
      y: view.top + 60,
      points: [pointFrom(0, 0), pointFrom(80, 40)],
      simulatePressure: true,
      strokeColor: "#dc2626",
      opacity: 70,
    }),
  );
  const background = convertToFcboardElements([
    {
      type: "rectangle",
      x: view.left - 10,
      y: view.top - 10,
      width: view.right - view.left + 20,
      height: view.bottom - view.top + 20,
    },
  ]);
  act(() =>
    api.updateScene({
      elements: [...background, ...source],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    }),
  );
  return source.map(
    (element) => api.getSceneElements().find((item) => item.id === element.id)!,
  );
};
const write = (source: readonly FcboardElement[], answer = "2") =>
  insertText(api, answer, undefined, undefined, source, "match", {
    textOnly: true,
    mode: "inline",
  });

it("moves source and editable answer to the next real board, supports undo/redo, then opens through existing navigation", async () => {
  const [source] = fill();
  const original = await pages();
  const invalidate = vi.spyOn(classroomCommands, "invalidate");
  let ids: string[] = [];
  act(() => {
    ids = write([source]);
  });
  let workspace = await pages();
  expect(workspace.active).toBe(original.active);
  expect(workspace.boards).toHaveLength(2);
  expect(api.getSceneElements().some((item) => item.id === source.id)).toBe(
    false,
  );
  const result = workspace.boards[1];
  expect(result.elements.find((item) => item.id === source.id)).toMatchObject({
    strokeColor: "#dc2626",
    opacity: 70,
  });
  expect(result.elements.find((item) => ids.includes(item.id))).toMatchObject({
    type: "text",
    text: "2",
    strokeColor: "#dc2626",
  });
  expect(invalidate).not.toHaveBeenCalled();
  Keyboard.undo();
  await waitFor(async () => expect((await pages()).boards).toHaveLength(1));
  expect(api.getSceneElements().some((item) => item.id === source.id)).toBe(
    true,
  );
  Keyboard.redo();
  await waitFor(async () => expect((await pages()).boards).toHaveLength(2));
  expect(api.getSceneElements().some((item) => item.id === source.id)).toBe(
    false,
  );
  workspace = await pages();
  expect(workspace.boards[1].id).toBe(result.id);
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.next_board") }),
  );
  await waitFor(() =>
    expect(api.getSceneElements().some((item) => ids.includes(item.id))).toBe(
      true,
    ),
  );
  expect((await pages()).active).toBe(result.id);
});

it("keeps independent out-of-order functions on the active page without invalidating sibling requests", async () => {
  const source = fill(2);
  const active = (await pages()).active;
  const invalidate = vi.spyOn(classroomCommands, "invalidate");
  const output = (index: number) => {
    const [left, top, right, bottom] = getCommonBounds([source[index]]);
    return drawPlot(
      api,
      validatedPlot({ expression: index ? "x^2" : "x+1" }),
      { x: right + 260, y: bottom + 240 },
      [],
      undefined,
      true,
      { left, top, right, bottom },
      [source[index].id],
    );
  };
  let second: string[] = [];
  let first: string[] = [];
  act(() => {
    second = output(1);
  });
  expect(api.getSceneElements().some((item) => item.id === source[0].id)).toBe(
    true,
  );
  act(() => {
    first = output(0);
  });
  const workspace = await pages();
  expect(workspace.active).toBe(active);
  expect(workspace.boards).toHaveLength(1);
  for (const [index, ids] of [
    [0, first],
    [1, second],
  ] as const) {
    const owner = workspace.boards.find((page) =>
      page.elements.some((item) => ids.includes(item.id)),
    )!;
    expect(owner.elements.some((item) => item.id === source[index].id)).toBe(
      true,
    );
    expect(
      owner.elements.some((item) => item.id === source[1 - index].id),
    ).toBe(true);
    expect(
      owner.elements.find((item) => ids.includes(item.id))?.customData?.fcPlot
        .sourceIds,
    ).toEqual([source[index].id]);
  }
  expect(invalidate).not.toHaveBeenCalled();
});

it("moves the existing generated PNG with its source and binary pixels, without a second model request", async () => {
  const [source] = fill();
  const dataURL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==" as DataURL;
  const [left, top, right, bottom] = getCommonBounds([source]);
  let ids: string[] = [];
  await act(async () => {
    ids = await insertImageResult(
      api,
      { dataURL, mimeType: "image/png", width: 1000, height: 600 },
      new AbortController().signal,
      {
        bounds: { left, top, right, bottom },
        replaceIds: [source.id],
      },
    );
  });
  const workspace = await pages();
  expect(workspace.boards).toHaveLength(2);
  const page = workspace.boards[1];
  expect(page.elements.some((item) => item.id === source.id)).toBe(true);
  const image = page.elements.find((item) => ids.includes(item.id))!;
  expect(image.type).toBe("image");
  if (image.type !== "image" || !image.fileId) {
    throw new Error("Missing generated image");
  }
  expect(page.files[image.fileId]).toMatchObject({
    dataURL,
    mimeType: "image/png",
  });
  expect(image.width / image.height).toBeCloseTo(1000 / 600);
  expect(
    workspace.boards[0].elements.some((item) => item.id === source.id),
  ).toBe(false);
});

it("keeps a result on the current board when its normal size fits", async () => {
  const [source] = fill();
  act(() =>
    api.updateScene({
      elements: [source],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    }),
  );
  let ids: string[] = [];
  act(() => {
    ids = write([source]);
  });
  expect((await pages()).boards).toHaveLength(1);
  expect(api.getSceneElements().some((item) => item.id === source.id)).toBe(
    true,
  );
  expect(api.getSceneElements().some((item) => ids.includes(item.id))).toBe(
    true,
  );
});

it("does not move ink or create a page when the private result rendering fails or its source changed", async () => {
  const [source] = fill();
  const before = api.getSceneElements();
  expect(() =>
    writeResultPage(api, [source], () => {
      throw new Error("render failed");
    }),
  ).toThrow("render failed");
  expect(api.getSceneElements()).toEqual(before);
  expect((await pages()).boards).toHaveLength(1);
  act(() =>
    api.updateScene({
      elements: before.map((item) =>
        item.id === source.id
          ? newElementWith(item, { strokeColor: "#0000ff" })
          : item,
      ),
    }),
  );
  const renderResult = vi.fn();
  expect(() => writeResultPage(api, [source], renderResult)).toThrow(
    "Source changed",
  );
  expect(renderResult).not.toHaveBeenCalled();
  expect((await pages()).boards).toHaveLength(1);
});

it("does not resurrect an undone result page when the user erases and redoes erasing its source", async () => {
  const [source] = fill();
  act(() => {
    write([source]);
  });
  expect((await pages()).boards).toHaveLength(2);
  Keyboard.undo();
  await waitFor(async () => expect((await pages()).boards).toHaveLength(1));
  act(() =>
    api.updateScene({
      elements: api
        .getSceneElements()
        .map((item) =>
          item.id === source.id
            ? newElementWith(item, { isDeleted: true })
            : item,
        ),
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    }),
  );
  expect((await pages()).boards).toHaveLength(1);
  Keyboard.undo();
  Keyboard.redo();
  expect((await pages()).boards).toHaveLength(1);
});

it("fits the transferred group inside the actual resized board above its taller toolbar", async () => {
  act(() => api.updateScene({ appState: { width: 800, height: 600 } }));
  const state = api.getAppState();
  const toolbar = document.querySelector<HTMLElement>(
    `.fcboard[data-fcboard-id="${api.id}"] .fc-unified-toolbar`,
  )!;
  expect(toolbar).not.toBeNull();
  vi.spyOn(toolbar, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: state.offsetTop + 420,
    top: state.offsetTop + 420,
    bottom: state.offsetTop + 600,
    left: 0,
    right: 800,
    width: 800,
    height: 180,
    toJSON: () => ({}),
  });
  const [source] = fill();
  act(() => {
    write([source], "Answer");
  });
  const page = (await pages()).boards[1];
  const [left, top, right, bottom] = getCommonBounds(page.elements);
  const zoom = page.view.zoom.value;
  expect(left).toBeGreaterThanOrEqual(-page.view.scrollX + 16 / zoom - 0.01);
  expect(top).toBeGreaterThanOrEqual(-page.view.scrollY + 16 / zoom - 0.01);
  expect(right).toBeLessThanOrEqual(-page.view.scrollX + 784 / zoom + 0.01);
  expect(bottom).toBeLessThanOrEqual(-page.view.scrollY + 404 / zoom + 0.01);
});

it("keeps a handwritten function and its fitted graph visible on a short screen", async () => {
  const source = newFreeDrawElement({
    type: "freedraw",
    x: 140,
    y: 90,
    points: [pointFrom(0, 0), pointFrom(100, 65)],
    simulatePressure: true,
  });
  let ids: string[] = [];
  act(() => {
    api.updateScene({
      elements: [source],
      appState: { width: 773, height: 360 },
    });
    ids = drawPlot(
      api,
      validatedPlot({ expression: "y=x" }),
      { x: 490, y: 410 },
      [],
      undefined,
      true,
      { left: 140, top: 90, right: 240, bottom: 155 },
      [source.id],
    );
  });
  expect((await pages()).boards).toHaveLength(1);
  expect(api.getSceneElements().some((item) => item.id === source.id)).toBe(
    true,
  );
  expect(ids.length).toBeGreaterThan(0);
  expect(
    ids.every((id) => api.getSceneElements().some((item) => item.id === id)),
  ).toBe(true);
});
