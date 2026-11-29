import { Fcboard, convertToFcboardElements } from "@fcboard/fcboard";
import { FONT_FAMILY } from "@fcboard/common";
import { getNormalizedZoom } from "@fcboard/fcboard/scene";
import { newElementWith } from "@fcboard/element";
import { act, render } from "@fcboard/fcboard/tests/test-utils";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { registerCanvasCommands } from "./canvasCommands";
import { classroomCommands } from "./commands";
import { contentViewport } from "./board";
import { currentSettings, saveSettings } from "./settings";
import * as transport from "./aiTransport";

let api: FcboardImperativeAPI;
let release: () => void;
beforeEach(async () => {
  await render(
    <Fcboard
      onFcboardAPI={(value) => {
        api = value;
      }}
    />,
  );
  release = registerCanvasCommands(api);
});
afterEach(() => release());
const execute = async (name: string, args: Record<string, unknown> = {}) => {
  let result: unknown;
  await act(async () => {
    result = await classroomCommands.execute({ name, args });
  });
  return result as { ids: string[] };
};

it("atomically draws arbitrary paths, smooth curves and independently erasable positioned labels on a panned canvas", async () => {
  act(() =>
    api.updateScene({
      appState: {
        zoom: { value: getNormalizedZoom(0.5) },
        scrollX: 140,
        scrollY: -60,
      },
    }),
  );
  const viewport = contentViewport(api);
  const before = api.getAppState();
  const result = await execute("canvas.ink", {
    coordinateSpace: "viewport",
    revision: classroomCommands.revision,
    strokes: [
      [
        [100, 200],
        [350, 100],
        [600, 200],
      ],
    ],
    curves: [
      [
        [100, 400],
        [200, 100],
        [500, 700],
        [600, 400],
      ],
    ],
    closed: true,
    pen: "brush",
    color: "#168abc",
    select: false,
    labels: [{ text: "任意说明 U", position: [350, 250], fontSize: 32 }],
  });
  const elements = api.getSceneElements();
  expect(result.ids).toEqual(elements.map((element) => element.id));
  expect(elements.map((element) => element.type)).toEqual([
    "freedraw",
    "freedraw",
    "text",
  ]);
  const [path, curve, label] = elements;
  expect(path.type === "freedraw" && path.points).toHaveLength(4);
  expect(curve.type === "freedraw" && curve.points.length).toBeGreaterThan(4);
  expect(label.x).toBeCloseTo(
    viewport.left + (viewport.right - viewport.left) * 0.35,
  );
  expect(label.y).toBeCloseTo(
    viewport.top + (viewport.bottom - viewport.top) * 0.25,
  );
  expect(label).toMatchObject({
    text: "任意说明 U",
    fontSize: 32,
    fontFamily: FONT_FAMILY.Excalifont,
    groupIds: [],
  });
  expect(api.getAppState().currentItemStrokeColor).toBe(
    before.currentItemStrokeColor,
  );
  await execute("canvas.erase", { ids: [label.id] });
  expect(api.getSceneElements().map((element) => element.id)).toEqual([
    path.id,
    curve.id,
  ]);
});

it("places and edits any text at exact coordinates and font sizes while retaining its editable ID", async () => {
  const view = contentViewport(api);
  const result = await execute("canvas.text", {
    text: "一段任意文字",
    position: [400, 300],
    coordinateSpace: "viewport",
    fontSize: 40,
    presentation: "handwritten",
  });
  const [text] = api.getSceneElements();
  expect(result.ids).toEqual([text.id]);
  expect(text.x).toBeCloseTo(view.left + (view.right - view.left) * 0.4);
  expect(text.y).toBeCloseTo(view.top + (view.bottom - view.top) * 0.3);
  expect(text).toMatchObject({ type: "text", fontSize: 40 });
  await execute("canvas.text", {
    id: text.id,
    text: "已修改内容",
    position: [120, 140],
    fontSize: 22,
    presentation: "text",
  });
  expect(api.getSceneElements()).toHaveLength(1);
  expect(api.getSceneElements()[0]).toMatchObject({
    id: text.id,
    text: "已修改内容",
    x: 120,
    y: 140,
    fontSize: 22,
    fontFamily: FONT_FAMILY.Helvetica,
  });
});

it("changes future pen settings without modifying a selected object, and object style without changing the future pen", async () => {
  const [text] = convertToFcboardElements([
    { type: "text", text: "原有对象", x: 20, y: 40, strokeColor: "#aa0022" },
  ]);
  act(() =>
    api.updateScene({
      elements: [text],
      appState: { selectedElementIds: { [text.id]: true } },
    }),
  );
  await execute("canvas.style", { target: "pen", color: "#1177cc", width: 7 });
  expect(api.getSceneElements()[0]).toEqual(text);
  expect(api.getAppState()).toMatchObject({
    currentItemStrokeColor: "#1177cc",
    currentItemStrokeWidth: 7,
  });
  await execute("canvas.style", {
    target: "selection",
    color: "#33aa22",
    fontSize: 34,
  });
  expect(api.getSceneElements()[0]).toMatchObject({
    id: text.id,
    strokeColor: "#33aa22",
    fontSize: 34,
  });
  expect(api.getAppState()).toMatchObject({
    currentItemStrokeColor: "#1177cc",
    currentItemStrokeWidth: 7,
  });
  const locked = newElementWith(api.getSceneElements()[0], { locked: true });
  act(() => api.updateScene({ elements: [locked] }));
  await expect(
    execute("canvas.text", { id: text.id, text: "禁止修改" }),
  ).rejects.toThrow();
  expect(api.getSceneElements()[0]).toEqual(locked);
});

it("commits concurrent independent drawing batches without changing the other batch's style or labels", async () => {
  await act(async () => {
    await Promise.all(
      ["#ff2200", "#0044ee"].map((color, index) =>
        classroomCommands.execute({
          name: "canvas.ink",
          args: {
            color,
            select: false,
            strokes: [
              [
                [100 + index * 200, 100],
                [150 + index * 200, 150],
              ],
            ],
            labels: [
              {
                text: `说明${index}`,
                position: [100 + index * 200, 160],
                presentation: "text",
              },
            ],
          },
        }),
      ),
    );
  });
  const elements = api.getSceneElements();
  expect(elements.map((element) => element.strokeColor)).toEqual([
    "#ff2200",
    "#ff2200",
    "#0044ee",
    "#0044ee",
  ]);
  expect(
    elements
      .filter((element) => element.type === "text")
      .map((element) => element.text),
  ).toEqual(["说明0", "说明1"]);
});

it.each([
  {
    curves: [
      [
        [0, 0],
        [10000000, 10000000],
        [-10000000, 10000000],
        [0, 0],
      ],
    ],
  },
  {
    curves: [
      [
        [0, 0],
        [1, 1],
        [2, 2],
      ],
    ],
  },
  {
    strokes: [
      [
        [0, 0],
        [10, 10],
      ],
    ],
    labels: [{ text: "无效", position: [1, Number.NaN] }],
  },
  {
    strokes: [
      [
        [0, 0],
        [10, 10],
      ],
    ],
    labels: [{ text: "无效", position: [1, 1], fontSize: -1 }],
  },
  {
    strokes: [
      [
        [0, 0],
        [10, 10],
      ],
    ],
    closed: "yes",
  },
])(
  "preserves all source objects when any part of an atomic drawing is invalid: %j",
  async (invalid) => {
    const [source] = convertToFcboardElements([
      { type: "text", text: "不能丢失", x: 20, y: 30 },
    ]);
    act(() => api.updateScene({ elements: [source] }));
    await expect(
      execute("canvas.ink", { ...invalid, replaceIds: [source.id] }),
    ).rejects.toThrow();
    expect(api.getSceneElements()).toEqual([source]);
  },
);

it("respects the shared configured answer presentation for exactly positioned text", async () => {
  const before = currentSettings();
  saveSettings({ ...before, answerStyle: "text" }, false);
  try {
    await execute("canvas.text", {
      text: "任意文字",
      position: [150, 170],
      fontSize: 26,
    });
    expect(api.getSceneElements()[0]).toMatchObject({
      type: "text",
      fontFamily: FONT_FAMILY.Helvetica,
    });
  } finally {
    saveSettings(before, false);
  }
});

it("repositions arbitrary generated handwriting as editable text while preserving its color and sources outside the edit", async () => {
  const original = await execute("canvas.text", {
    text: "Arbitrary words",
    presentation: "handwritten",
    sourceIds: [],
  });
  await execute("canvas.select", { ids: original.ids });
  await execute("canvas.style", {
    target: "selection",
    color: "#9911bb",
    opacity: 70,
  });
  const group = api
    .getSceneElements()
    .filter((element) => original.ids.includes(element.id));
  expect(group.every((element) => element.type === "freedraw")).toBe(true);
  await execute("canvas.style", { target: "pen", color: "#229944" });
  const result = await execute("canvas.text", {
    id: original.ids[0],
    text: "Different words",
    position: [180, 200],
    fontSize: 30,
  });
  expect(result.ids).toHaveLength(1);
  expect(api.getSceneElements()).toHaveLength(1);
  expect(api.getSceneElements()[0]).toMatchObject({
    type: "text",
    text: "Different words",
    x: 180,
    y: 200,
    fontSize: 30,
    strokeColor: "#9911bb",
    opacity: 70,
  });
  const before = api.getSceneElements()[0];
  await expect(execute("canvas.style", { target: "pen" })).rejects.toThrow();
  expect(api.getSceneElements()[0]).toEqual(before);
});

it("draws successive native pen batches in one portrait scene frame before the model finishes", async () => {
  const previous = currentSettings();
  saveSettings({ ...previous, apiKey: "test" }, false);
  const releaseSnapshot = classroomCommands.register(
    "canvas.snapshot",
    "@internal",
    () => ({ text: "" }),
  );
  const viewport = contentViewport(api);
  const frame = {
    left: viewport.left + 20,
    top: viewport.top + 20,
    right: viewport.left + 160,
    bottom: viewport.top + 220,
  };
  let nextPart!: () => void;
  let finish!: () => void;
  const post = vi
    .spyOn(transport, "postAI")
    .mockImplementation(async (_url, _key, body, _signal, chunk) => {
      const event = (value: object) =>
        chunk(`data: ${JSON.stringify(value)}\n\n`);
      const end = (id: string, output: unknown[]) => {
        event({
          type: "response.completed",
          response: { id, status: "completed", output },
        });
        return { status: 200, stream: true, data: "" };
      };
      if (body.previous_response_id) {
        return end("complete", []);
      }
      const batch = (index: number, name: string, points: number[][]) => {
        const item = {
          type: "function_call",
          name: "board_command",
          call_id: name,
          arguments: JSON.stringify({
            name: "canvas.ink",
            args: {
              drawing: {
                name: "Mechanism",
                size: [700, 1000],
                parts: [{ type: "path", name, points }],
              },
            },
          }),
        };
        event({
          type: "response.output_item.added",
          output_index: index,
          item: { ...item, arguments: "" },
        });
        event({
          type: "response.function_call_arguments.done",
          output_index: index,
          arguments: item.arguments,
        });
        return item;
      };
      const first = batch(0, "arm", [
        [100, 100],
        [500, 400],
      ]);
      await new Promise<void>((resolve) => {
        nextPart = resolve;
      });
      const second = batch(1, "support", [
        [500, 400],
        [600, 800],
      ]);
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return end("parts", [first, second]);
    });
  const pending = classroomCommands.execute({
    name: "pen.generate",
    args: {
      prompt: "Draw an adjustable mechanism",
      bounds: frame,
      size: [700, 1000],
    },
  });
  void pending.catch(() => {});
  try {
    await act(async () => {
      await vi.waitFor(() => expect(api.getSceneElements()).toHaveLength(1));
    });
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => {
      nextPart();
      await vi.waitFor(() => expect(api.getSceneElements()).toHaveLength(2));
    });
    const [arm, support] = api.getSceneElements();
    expect(arm.type).toBe("freedraw");
    expect(support.type).toBe("freedraw");
    expect(support.x).toBeCloseTo(arm.x + arm.width);
    expect(support.y).toBeCloseTo(arm.y + arm.height);
    await act(async () => {
      finish();
    });
    await expect(pending).resolves.toMatchObject({ ids: [arm.id, support.id] });
    await execute("canvas.erase", { ids: [arm.id] });
    expect(api.getSceneElements().map(({ id }) => id)).toEqual([support.id]);
  } finally {
    nextPart?.();
    finish?.();
    post.mockRestore();
    releaseSnapshot();
    saveSettings(previous, false);
  }
});
