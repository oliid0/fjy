import { Fcboard } from "@fcboard/fcboard";
import { sceneCoordsToViewportCoords } from "@fcboard/common";
import { Capacitor, CapacitorHttp } from "@capacitor/core";

import { screen, waitFor } from "@testing-library/react";
import { t } from "@fcboard/fcboard/i18n";

import { Keyboard } from "@fcboard/fcboard/tests/helpers/ui";
import { act, fireEvent, render } from "@fcboard/fcboard/tests/test-utils";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { render as renderControls } from "./test/render";
import { observeInkAssistance } from "./inkAssistance";
import * as narration from "./narration";
import * as ocr from "./ocr";
import { MindMapControls } from "./MindMapControls";
import { defaults, saveSettings } from "./settings";
import {
  configureInsertion,
  insertionDefaults,
  readInsertions,
  renderInsertion,
} from "./insertObjects";
import { boardWritingParts, insertionWritingTargets } from "./insertionWriting";

vi.mock("@capacitor/core", async (original) => ({
  ...(await original<typeof import("@capacitor/core")>()),
  CapacitorHttp: { post: vi.fn() },
}));

afterEach(() => vi.unstubAllGlobals());

const setup = async (scale = 1) => {
  let api!: FcboardImperativeAPI;
  const editor = await render(
    <Fcboard
      handleKeyboardGlobally
      UIOptions={{ unifiedToolbar: true }}
      onMount={({ excalidrawAPI }) => {
        api = excalidrawAPI;
      }}
    />,
  );
  await act(async () => {
    await renderInsertion(
      api,
      configureInsertion(insertionDefaults("mindmap", { x: 100, y: 100 }), {
        outline: "Root\n  First\n    Leaf\n  Second",
        nodeSize: { width: 140 * scale, height: 48 * scale },
        width: 360 * scale,
        height: 144 * scale,
      }),
    );
    api.updateScene({ appState: { width: 1600, height: 900 } });
    api.setActiveTool({ type: "freedraw" });
  });
  const controls = renderControls(<MindMapControls api={api} />);
  const canvas = editor.container.querySelector("canvas.interactive")!;
  const pointer = (
    target: Element | Window,
    type: string,
    x: number,
    y: number,
  ) =>
    fireEvent(
      target,
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        clientX: x,
        clientY: y,
        pointerId: 1,
        isPrimary: true,
        pointerType: "pen",
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        pressure: 0.6,
        width: 1,
        height: 1,
      }),
    );
  const targets = () =>
    insertionWritingTargets(boardWritingParts(api.getSceneElements()));
  const select = (index: number) => {
    act(() => api.setActiveTool({ type: "lasso" }));
    const node = targets()[index];
    pointer(
      canvas,
      "pointerdown",
      node.x + node.width / 2,
      node.y + node.height / 2,
    );
    pointer(
      canvas,
      "pointerup",
      node.x + node.width / 2,
      node.y + node.height / 2,
    );
  };
  return {
    api,
    controls,
    editor,
    canvas,
    pointer,
    select: (index: number) => {
      select(index);
      act(() => api.setActiveTool({ type: "freedraw" }));
    },
    targets,
  };
};

it("selects a single node without adding ink, then clears, adds and deletes its complete branch", async () => {
  const { api, select } = await setup();
  select(1);
  expect(
    api.getSceneElements().some((element) => element.type === "freedraw"),
  ).toBe(false);
  expect(api.getAppState().selectedElementIds).toEqual({});
  expect(
    await screen.findByRole("button", { name: t("fcboard.mindmap_move_node") }),
  ).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.mindmap_clear_node") }),
  );
  await waitFor(() =>
    expect(readInsertions(api)[0].outline).toBe("Root\n  \n    Leaf\n  Second"),
  );
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.mindmap_add_child") }),
  );
  await waitFor(() =>
    expect(readInsertions(api)[0].outline.split("\n")).toHaveLength(5),
  );
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.mindmap_delete_node") }),
  );
  await waitFor(() =>
    expect(readInsertions(api)[0].outline).toBe("Root\n  Second"),
  );
  expect(
    screen.queryByRole("button", { name: t("fcboard.mindmap_move_node") }),
  ).toBeNull();
  Keyboard.undo();
  expect(readInsertions(api)[0].outline.split("\n")).toHaveLength(5);
});

it("activates node controls on a real pointer release exactly once", async () => {
  const { api, pointer, select } = await setup();
  select(1);
  const button = await screen.findByRole("button", {
    name: t("fcboard.mindmap_add_child"),
  });
  pointer(button, "pointerdown", 400, 200);
  expect(readInsertions(api)[0].outline.split("\n")).toHaveLength(4);
  pointer(button, "pointerup", 400, 200);
  await waitFor(() =>
    expect(readInsertions(api)[0].outline.split("\n")).toHaveLength(5),
  );
  fireEvent.click(button, { detail: 1 });
  expect(readInsertions(api)[0].outline.split("\n")).toHaveLength(5);
});

it.each([1, 2])(
  "drags a node at scale %s without collapsing size, commits one undo and rolls back cancellation",
  async (scale) => {
    const { api, pointer, select, targets } = await setup(scale);
    select(1);
    const before = targets();
    expect(
      before.every(
        (target) =>
          target.width === 140 * scale && target.height === 48 * scale,
      ),
    ).toBe(true);
    const button = await screen.findByRole("button", {
      name: t("fcboard.mindmap_move_node"),
    });
    pointer(button, "pointerdown", 200, 200);
    pointer(window, "pointermove", 250, 230);
    expect(targets()[1]).toMatchObject({
      x: before[1].x + 50,
      y: before[1].y + 30,
    });
    expect(targets()[2]).toMatchObject({ x: before[2].x, y: before[2].y });
    pointer(window, "pointerup", 270, 240);
    expect(
      targets().every(
        (target) =>
          target.width === 140 * scale && target.height === 48 * scale,
      ),
    ).toBe(true);
    expect(targets()[1]).toMatchObject({
      x: before[1].x + 70,
      y: before[1].y + 40,
    });
    Keyboard.undo();
    expect(targets()[1]).toMatchObject({ x: before[1].x, y: before[1].y });
    Keyboard.redo();
    expect(targets()[1]).toMatchObject({
      x: before[1].x + 70,
      y: before[1].y + 40,
    });
    pointer(
      screen.getByRole("button", { name: t("fcboard.mindmap_move_node") }),
      "pointerdown",
      200,
      200,
    );
    pointer(window, "pointermove", 300, 300);
    fireEvent(window, new Event("pointercancel", { bubbles: true }));
    await waitFor(() =>
      expect(targets()[1]).toMatchObject({
        x: before[1].x + 70,
        y: before[1].y + 40,
      }),
    );
    pointer(
      screen.getByRole("button", { name: t("fcboard.mindmap_move_node") }),
      "pointerdown",
      200,
      200,
    );
    pointer(window, "pointermove", 250, 250);
    act(() => {
      api.updateScene({ elements: [] });
    });
    pointer(window, "pointerup", 300, 300);
    expect(readInsertions(api)).toEqual([]);
    expect(
      screen.queryByRole("button", { name: t("fcboard.mindmap_move_node") }),
    ).toBeNull();
  },
);

it("lets palm and pen-side-button erasing reach the canvas without selecting a node", async () => {
  const { canvas, targets } = await setup();
  const node = targets()[1];
  for (const contact of [
    { pointerType: "touch", width: 80, height: 90, buttons: 1 },
    { pointerType: "pen", width: 1, height: 1, buttons: 33 },
  ]) {
    for (const type of ["pointerdown", "pointerup"]) {
      fireEvent(
        canvas,
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          pointerId: 20,
          isPrimary: true,
          clientX: node.x + 40,
          clientY: node.y + 20,
          button: 0,
          pressure: 0.6,
          ...contact,
          ...(type === "pointerup" ? { buttons: 0 } : {}),
        }),
      );
    }
    expect(
      screen.queryByRole("button", { name: t("fcboard.mindmap_move_node") }),
    ).toBeNull();
  }
});

it("keeps first-contact raw handwriting attached through move, clear and undo without waiting for OCR", async () => {
  const { api, canvas, pointer, targets } = await setup();
  const stop = observeInkAssistance(
    api,
    () => {},
    () => {},
  );
  try {
    const node = targets()[1];
    pointer(canvas, "pointerdown", node.x + 20, node.y + 20);
    pointer(canvas, "pointermove", node.x + 50, node.y + 25);
    pointer(canvas, "pointerup", node.x + 60, node.y + 25);
    const ink = api
      .getSceneElements()
      .find((element) => element.type === "freedraw")!;
    expect(ink.customData?.fcInsertion).toMatchObject({
      id: node.insertion.id,
      inkCell: 1,
    });
    expect(ink.groupIds).toContain(node.insertion.id);
    const button = await screen.findByRole("button", {
      name: t("fcboard.mindmap_move_node"),
    });
    pointer(button, "pointerdown", 200, 200);
    pointer(window, "pointermove", 240, 230);
    pointer(window, "pointerup", 250, 240);
    expect(
      api.getSceneElements().find((element) => element.id === ink.id),
    ).toMatchObject({ x: ink.x + 50, y: ink.y + 40 });
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.mindmap_clear_node") }),
    );
    await waitFor(() =>
      expect(
        api.getSceneElements().some((element) => element.id === ink.id),
      ).toBe(false),
    );
    Keyboard.undo();
    expect(
      api.getSceneElements().some((element) => element.id === ink.id),
    ).toBe(true);
  } finally {
    stop();
  }
});

it("lets the operation frame own the next node-interior drag and corner scale after circling the map", async () => {
  const { api, canvas, pointer, targets } = await setup();
  const original = targets();
  const left = Math.min(...original.map((node) => node.x)) - 30;
  const top = Math.min(...original.map((node) => node.y)) - 30;
  const right = Math.max(...original.map((node) => node.x + node.width)) + 30;
  const bottom = Math.max(...original.map((node) => node.y + node.height)) + 30;
  act(() => api.setActiveTool({ type: "lasso" }));
  pointer(canvas, "pointerdown", left, top);
  for (const [x, y] of [
    [right, top],
    [right, bottom],
    [left, bottom],
  ]) {
    pointer(canvas, "pointermove", x, y);
  }
  pointer(canvas, "pointerup", left, top);
  const selection = api.getAppState().whiteboardSelection!;
  expect(selection.elementIds.length).toBeGreaterThan(0);
  const node = original[1];
  pointer(canvas, "pointerdown", node.x + 30, node.y + 20);
  pointer(canvas, "pointermove", node.x + 60, node.y + 40);
  pointer(canvas, "pointerup", node.x + 70, node.y + 50);
  expect(targets()[1]).toMatchObject({ x: node.x + 40, y: node.y + 30 });
  expect(api.getAppState().whiteboardSelection!.elementIds).toEqual(
    selection.elementIds,
  );
  const box = api.getAppState().whiteboardSelection!.bounds;
  const width = targets()[0].width;
  pointer(canvas, "pointerdown", box.right, box.bottom);
  pointer(canvas, "pointermove", box.right + 60, box.bottom + 60);
  pointer(canvas, "pointerup", box.right + 60, box.bottom + 60);
  expect(targets()[0].width).toBeGreaterThan(width);
});

it("requests custom WAV synthesis when reading a four-line grid on Android", async () => {
  const endpoint = "https://tts.example.test/v1/audio/speech";
  saveSettings(
    {
      ...defaults,
      speech: "local",
      narrationEnabled: true,
      narrationProvider: "custom",
      narrationEndpoint: endpoint,
      narrationModel: "IndexTTS",
      narrationVoice: "file://classroom",
      narrationKey: "tts-key",
    },
    false,
  );
  const narrator = narration.createNarrator();
  const speak = vi
    .spyOn(narrator, "speak")
    .mockImplementation(async (_, options) => {
      const audio = await options!.audio!(new AbortController().signal);
      expect(audio).toMatchObject({ size: 46, type: "audio/wav" });
    });
  vi.spyOn(narration, "createNarrator").mockReturnValue(narrator);
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  const post = vi.spyOn(CapacitorHttp, "post").mockResolvedValue({
    status: 200,
    data: "UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8A\nAIA+AAACABAAZGF0YQIAAAAAAA==\n",
    headers: { "content-type": "audio/wav" },
    url: endpoint,
  });
  try {
    const { api } = await setup();
    await act(async () =>
      renderInsertion(
        api,
        configureInsertion(insertionDefaults("fourline", { x: 500, y: 400 }), {
          text: "Hello from the whiteboard",
        }),
      ),
    );
    const button = await screen.findByRole("button", {
      name: t("fcboard.pronunciation"),
    });
    fireEvent.click(button);
    await waitFor(() => expect(speak).toHaveBeenCalledTimes(1));
    await speak.mock.results[0].value;
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        url: endpoint,
        headers: expect.objectContaining({ Authorization: "Bearer tts-key" }),
        data: {
          model: "IndexTTS",
          voice: "file://classroom",
          input: "Hello from the whiteboard",
          response_format: "wav",
        },
      }),
    );
  } finally {
    localStorage.removeItem("fcboard-settings");
    sessionStorage.removeItem("fcboard-keys");
    vi.restoreAllMocks();
  }
});

it.each([
  { text: "study", ink: "today", language: "en-US" },
  { text: "你好", ink: "世界", language: "zh-CN" },
])(
  "converts ordinary four-line ink and reads the resulting $text without a second transcription",
  async ({ text, ink, language }) => {
    saveSettings(
      {
        ...defaults,
        speech: "custom",
        narrationEnabled: true,
        narrationEngine: "test-voice",
      },
      false,
    );
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ voiceURI: "test-voice", name: "System Test Voice" }],
    });
    const narrator = narration.createNarrator();
    const speak = vi.spyOn(narrator, "speak").mockResolvedValue(undefined);
    vi.spyOn(narration, "createNarrator").mockReturnValue(narrator);
    const recognize = vi
      .spyOn(ocr, "recognizeHandwriting")
      .mockResolvedValue(ink);
    const { api, canvas, pointer, targets } = await setup();
    const stop = observeInkAssistance(api, vi.fn(), vi.fn());
    try {
      await act(async () =>
        renderInsertion(
          api,
          configureInsertion(
            insertionDefaults("fourline", { x: 500, y: 400 }),
            {
              text,
            },
          ),
        ),
      );
      const button = await screen.findByRole("button", {
        name: t("fcboard.pronunciation"),
      });
      expect(button).toHaveStyle({ width: "44px", height: "44px" });
      fireEvent.click(button);
      await waitFor(() =>
        expect(speak).toHaveBeenCalledWith(text, {
          language,
          engine: "test-voice",
        }),
      );
      const grid = targets().find(
        (target) => target.insertion.kind === "fourline",
      )!;
      await waitFor(() => expect(button).toBeEnabled());
      const { x, y } = sceneCoordsToViewportCoords(
        {
          sceneX: grid.x + grid.width / 2,
          sceneY: grid.y + grid.height / 2,
        },
        api.getAppState(),
      );
      pointer(canvas, "pointerdown", x, y);
      pointer(canvas, "pointermove", x + 20, y + 8);
      pointer(canvas, "pointerup", x + 40, y + 8);
      await waitFor(() =>
        expect(
          api
            .getSceneElements()
            .find(
              (item) =>
                item.type === "freedraw" &&
                item.customData?.fcInsertion?.id === grid.insertion.id,
            ),
        ).toBeDefined(),
      );
      await waitFor(
        () =>
          expect(
            targets().find(
              (target) => target.insertion.id === grid.insertion.id,
            )?.text,
          ).toBe(`${text} ${ink}`),
        { timeout: 2500 },
      );
      fireEvent.click(button);
      await waitFor(() =>
        expect(speak).toHaveBeenCalledWith(`${text} ${ink}`, {
          language,
          engine: "test-voice",
        }),
      );
      expect(recognize).toHaveBeenCalledTimes(1);
    } finally {
      stop();
      localStorage.removeItem("fcboard-settings");
      vi.restoreAllMocks();
    }
  },
);
