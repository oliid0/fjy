import { t } from "@fcboard/fcboard/i18n";
import { factoryBrushWidths } from "@fcboard/element/factoryBrush";
import { pointFrom } from "@fcboard/math";
import { CaptureUpdateAction } from "@fcboard/element";

import { DEFAULT_ELEMENT_PROPS } from "@fcboard/common";

import type { FcboardFreeDrawElement } from "@fcboard/element/types";

import { boardContext } from "../../../app/fcboard/ai";

import { Fcboard } from "../index";
import { getNormalizedZoom } from "../scene";
import * as StaticScene from "../renderer/staticScene";
import * as NewElementScene from "../renderer/renderNewElementScene";

import { API } from "./helpers/api";
import { act, fireEvent, render, screen, within } from "./test-utils";

import type { FcboardImperativeAPI } from "../types";

const { h } = window;
const pointer = (
  canvas: Element,
  type: string,
  x: number,
  y: number,
  extra: Record<string, unknown> = {},
) => {
  fireEvent(
    canvas,
    Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      pressure: 0.5,
      width: 1,
      height: 1,
      ...extra,
    }),
  );
};
const draw = (canvas: Element) => {
  act(() => h.app.setActiveTool({ type: "freedraw" }));
  pointer(canvas, "pointerdown", 100, 200);
  pointer(canvas, "pointermove", 200, 200);
  pointer(canvas, "pointermove", 400, 200);
  pointer(canvas, "pointerup", 400, 200);
};
const live = () => h.elements.filter((element) => !element.isDeleted);

describe("APK-style whiteboard ink", () => {
  let time = 1000;
  beforeEach(() => {
    time = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => time);
  });
  afterEach(() => vi.restoreAllMocks());
  it("keeps a populated board static while live coalesced pressure ink paints in the overlay and stays readable through the API", async () => {
    const staticPaint = vi.spyOn(StaticScene, "renderStaticScene");
    const inkPaint = vi.spyOn(NewElementScene, "renderNewElementScene");
    let api!: FcboardImperativeAPI;
    try {
      const { container } = await render(
        <Fcboard
          UIOptions={{ unifiedToolbar: true }}
          onFcboardAPI={(value) => {
            api = value;
          }}
        />,
      );
      h.state.width = 1600;
      h.state.height = 900;
      const background = Array.from({ length: 100 }, (_, index) =>
        API.createElement({
          type: "rectangle",
          x: (index % 20) * 70,
          y: Math.floor(index / 20) * 70,
          width: 30,
          height: 30,
        }),
      );
      API.updateScene({ elements: background });
      act(() => {
        API.setAppState({ whiteboardPressure: true });
        h.app.setActiveTool({ type: "freedraw" });
      });
      const canvas = container.querySelector("canvas.interactive")!;
      const overlay =
        container.querySelector<HTMLCanvasElement>("canvas.new-element")!;
      pointer(canvas, "pointerdown", 100, 500, {
        pointerType: "pen",
        pressure: 0.2,
      });
      const staticBefore = staticPaint.mock.calls.length;
      const liveBefore = inkPaint.mock.calls.length;
      for (let index = 1; index <= 12; index++) {
        pointer(canvas, "pointermove", 100 + index * 20, 500 + index, {
          pointerType: "pen",
          pressure: 0.8,
          getCoalescedEvents: () => [
            { clientX: 90 + index * 20, clientY: 500 + index, pressure: 0.4 },
          ],
        });
      }
      const active = api
        .getSceneElements()
        .find((element) => element.type === "freedraw")!;
      expect(active.points).toHaveLength(25);
      expect(active.points.at(-1)).toEqual([240, 12]);
      expect(active.pressures.slice(-2)).toEqual([0.4, 0.8]);
      expect(staticPaint.mock.calls.length).toBe(staticBefore);
      expect(inkPaint.mock.calls.length - liveBefore).toBe(12);
      expect(overlay.width).toBeGreaterThan(1);
      expect(
        inkPaint.mock.lastCall?.[0].activeInkElements?.map(
          (element) => element.id,
        ),
      ).toEqual([active.id]);
      expect(
        staticPaint.mock.lastCall?.[0].visibleElements.some(
          (element) => element.id === active.id,
        ),
      ).toBe(false);
      const crop = vi.spyOn(CanvasRenderingContext2D.prototype, "drawImage");
      crop.mockClear();
      try {
        await boardContext(api, false, undefined, {
          left: 90,
          top: 490,
          right: 360,
          bottom: 530,
        });
        expect(crop.mock.calls.map((call) => call[0])).toEqual([
          container.querySelector("canvas.static"),
          container.querySelector("canvas.new-element"),
        ]);
        expect(crop.mock.calls[0].slice(1)).toEqual(
          crop.mock.calls[1].slice(1),
        );
      } finally {
        crop.mockRestore();
      }
      pointer(canvas, "pointerup", 350, 514, {
        pointerType: "pen",
        pressure: 0,
      });
      expect(staticPaint.mock.calls.length).toBeGreaterThan(staticBefore);
      expect(
        staticPaint.mock.lastCall?.[0].visibleElements.some(
          (element) => element.id === active.id,
        ),
      ).toBe(true);
      expect(overlay.width).toBe(1);
      expect(overlay.height).toBe(1);
      expect(active.points.at(-1)).toEqual([250, 14]);
      expect(active.pressures.at(-1)).toBe(0);
      fireEvent.click(screen.getByTestId("button-undo"));
      expect(api.getSceneElements()).toHaveLength(100);
    } finally {
      staticPaint.mockRestore();
      inkPaint.mockRestore();
    }
  });

  it("keeps the other active contact visible when one stroke merges into the static board", async () => {
    const inkPaint = vi.spyOn(NewElementScene, "renderNewElementScene");
    const staticPaint = vi.spyOn(StaticScene, "renderStaticScene");
    try {
      const { container } = await render(
        <Fcboard UIOptions={{ unifiedToolbar: true }} />,
      );
      h.state.width = 1600;
      h.state.height = 900;
      const canvas = container.querySelector("canvas.interactive")!;
      API.setAppState({ multiStroke: true });
      act(() => h.app.setActiveTool({ type: "freedraw" }));
      pointer(canvas, "pointerdown", 100, 200, {
        pointerId: 11,
        pointerType: "pen",
      });
      pointer(canvas, "pointerdown", 100, 300, {
        pointerId: 12,
        pointerType: "pen",
      });
      pointer(canvas, "pointermove", 200, 200, {
        pointerId: 11,
        pointerType: "pen",
      });
      pointer(canvas, "pointermove", 200, 300, {
        pointerId: 12,
        pointerType: "pen",
      });
      const [first, second] = live();
      expect(
        inkPaint.mock.lastCall?.[0].activeInkElements?.map(
          (element) => element.id,
        ),
      ).toEqual([first.id, second.id]);
      pointer(canvas, "pointerup", 240, 300, {
        pointerId: 12,
        pointerType: "pen",
      });
      expect(
        inkPaint.mock.lastCall?.[0].activeInkElements?.map(
          (element) => element.id,
        ),
      ).toEqual([first.id]);
      expect(
        staticPaint.mock.lastCall?.[0].visibleElements.map(
          (element) => element.id,
        ),
      ).toEqual([second.id]);
      const staticBefore = staticPaint.mock.calls.length;
      pointer(canvas, "pointermove", 300, 200, {
        pointerId: 11,
        pointerType: "pen",
      });
      expect(staticPaint.mock.calls.length).toBe(staticBefore);
      pointer(canvas, "pointerup", 320, 200, {
        pointerId: 11,
        pointerType: "pen",
      });
      fireEvent.click(screen.getByTestId("button-undo"));
      expect(live().map((element) => element.id)).toEqual([second.id]);
      time += 400;
      fireEvent.click(screen.getByTestId("button-undo"));
      expect(live()).toEqual([]);
    } finally {
      inkPaint.mockRestore();
      staticPaint.mockRestore();
    }
  });
  it.each([
    "text",
    "shape",
    "magic",
    "function",
    "calculation",
    "language",
  ] as const)(
    "keeps %s recognition on one committed writer when additional fingers arrive",
    async (mode) => {
      const { container } = await render(
        <Fcboard UIOptions={{ unifiedToolbar: true }} />,
      );
      const canvas = container.querySelector("canvas.interactive")!;
      act(() => {
        h.app.api.updateScene({
          appState: { currentItemInkAssist: mode, multiStroke: true },
        });
        h.app.setActiveTool({ type: "freedraw" });
      });
      const initial = {
        scrollX: h.state.scrollX,
        scrollY: h.state.scrollY,
        zoom: h.state.zoom.value,
      };
      const committed = vi.fn();
      const stop = h.app.api.onInkCommit(committed);
      try {
        pointer(canvas, "pointerdown", 100, 160, {
          pointerId: 1,
          pointerType: "touch",
          width: 12,
          height: 45,
        });
        pointer(canvas, "pointermove", 160, 160, {
          pointerId: 1,
          pointerType: "touch",
          width: 12,
          height: 45,
        });
        for (let id = 2; id <= 5; id++) {
          pointer(canvas, "pointerdown", 100, 100 + id * 60, {
            pointerId: id,
            pointerType: "touch",
            width: 12,
            height: 45,
          });
        }
        expect(live()).toHaveLength(1);
        for (let id = 1; id <= 5; id++) {
          pointer(canvas, "pointermove", 260, 100 + id * 60, {
            pointerId: id,
            pointerType: "touch",
            width: 12,
            height: 45,
          });
          pointer(canvas, "pointerup", 300, 100 + id * 60, {
            pointerId: id,
            pointerType: "touch",
            width: 12,
            height: 45,
          });
        }
        expect(live()).toHaveLength(1);
        expect(new Set(live().map((stroke) => stroke.id)).size).toBe(1);
        expect(committed).toHaveBeenCalledTimes(1);
        live().forEach((stroke) => {
          expect(stroke.type).toBe("freedraw");
          expect(stroke.customData?.fcInk.assist).toBe(mode);
          if (stroke.type === "freedraw") {
            expect(stroke.points.at(-1)).toEqual([200, 0]);
          }
        });
        expect({
          scrollX: h.state.scrollX,
          scrollY: h.state.scrollY,
          zoom: h.state.zoom.value,
        }).toEqual(initial);
      } finally {
        stop();
      }
    },
  );

  it("switches local and whole-object erasing through buttons rather than an editable field", async () => {
    await render(<Fcboard UIOptions={{ unifiedToolbar: true }} />);
    const eraser = screen.getByRole("button", {
      name: t("toolBar.eraser"),
    });
    fireEvent.click(eraser);
    fireEvent.click(
      within(
        screen.getByRole("group", { name: t("fcboard.erase_mode") }),
      ).getByRole("button", { name: t("fcboard.erase_entire_object") }),
    );
    expect(h.state.eraserMode).toBe("region");
    time += 400;
    fireEvent.click(eraser);
    fireEvent.click(
      screen.getByRole("button", {
        name: t("fcboard.erase_part_of_a_stroke"),
      }),
    );
    expect(h.state.eraserMode).toBe("stroke");
    expect(
      screen.queryByRole("textbox", { name: t("fcboard.erase_mode") }),
    ).toBeNull();
  });
  it.each([false, true])(
    "finishes fountain tips only on lift in multi-stroke mode %s",
    async (multiStroke) => {
      const { container } = await render(
        <Fcboard UIOptions={{ unifiedToolbar: true }} />,
      );
      const canvas = container.querySelector("canvas.interactive")!;
      act(() => {
        API.setAppState({
          currentItemPenMode: "brush",
          multiStroke,
          whiteboardPressure: true,
        });
        h.app.setActiveTool({ type: "freedraw" });
      });
      const current = () => live()[0] as FcboardFreeDrawElement;
      pointer(canvas, "pointerdown", 100, 200, { pointerType: "pen" });
      pointer(canvas, "pointermove", 200, 200, {
        pointerType: "pen",
        pressure: 0.8,
      });
      pointer(canvas, "pointermove", 200, 200, {
        pointerType: "pen",
        pressure: 0.2,
      });
      expect(current().pressures.slice(-2)).toEqual([0.8, 0.2]);
      expect(factoryBrushWidths(current()).at(-1)).toBeGreaterThan(0);
      pointer(canvas, "pointerup", 250, 220, {
        pointerType: "pen",
        pressure: 0,
        getCoalescedEvents: () => [
          { clientX: 225, clientY: 210, pressure: 0.1 },
        ],
      });
      expect(current().points.slice(-2)).toEqual([
        [125, 10],
        [150, 20],
      ]);
      expect(current().pressures.slice(-2)).toEqual([0.1, 0]);
      expect(current().customData?.fcInk.finished).toBe(true);
      expect(factoryBrushWidths(current()).at(-1)).toBe(0);
      const completed = current();
      fireEvent.click(screen.getByTestId("button-undo"));
      expect(live()).toHaveLength(0);
      fireEvent.click(screen.getByTestId("button-redo"));
      expect(current().points).toEqual(completed.points);
      expect(factoryBrushWidths(current()).at(-1)).toBe(0);
    },
  );

  it("keeps hard and fountain widths independent and uses the firmware's integer thickness range", async () => {
    const { container } = await render(
      <Fcboard
        UIOptions={{
          unifiedToolbar: true,
          inkProfile: {
            hardPenWidth: 4,
            brushPenWidth: 15,
            palmThreshold: 36,
            eraserSize: 60,
            penWidthMax: 20,
          },
        }}
      />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    draw(canvas);
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    let settings = screen.getByRole("dialog", {
      name: t("fcboard.pen_and_object_properties"),
    });
    const thickness = settings.querySelector("input[type='range']")!;
    expect(thickness).toHaveAttribute("min", "2");
    expect(thickness).toHaveAttribute("max", "20");
    expect(thickness).toHaveAttribute("step", "1");
    fireEvent.change(thickness, { target: { value: "8" } });
    fireEvent.click(
      settings.querySelector(`button[aria-label='${t("fcboard.fountain")}']`)!,
    );
    pointer(canvas, "pointerdown", 100, 250);
    pointer(canvas, "pointermove", 200, 250);
    pointer(canvas, "pointerup", 200, 250);
    expect(live().at(-1)!.strokeWidth).toBeCloseTo(15);
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    settings = screen.getByRole("dialog", {
      name: t("fcboard.pen_and_object_properties"),
    });
    fireEvent.change(settings.querySelector("input[type='range']")!, {
      target: { value: "20" },
    });
    fireEvent.click(
      settings.querySelector(
        `button[aria-label='${t("fcboard.normal_brush")}']`,
      )!,
    );
    pointer(canvas, "pointerdown", 100, 300);
    pointer(canvas, "pointermove", 200, 300);
    pointer(canvas, "pointerup", 200, 300);
    expect(live().at(-1)!.strokeWidth).toBeCloseTo(8);
    expect(live()[1].strokeWidth).toBeCloseTo(15);
  });
  it("moves the canvas one-to-one with the touch centroid and reverses immediately at the native scale limit", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    act(() => {
      API.setAppState({
        scrollX: 0,
        scrollY: 0,
        zoom: { value: getNormalizedZoom(1) },
      });
      h.app.setActiveTool({ type: "hand" });
    });
    pointer(canvas, "pointerdown", 100, 100, {
      pointerId: 31,
      pointerType: "touch",
    });
    pointer(canvas, "pointerdown", 300, 100, {
      pointerId: 32,
      pointerType: "touch",
    });
    pointer(canvas, "pointermove", 150, 120, {
      pointerId: 31,
      pointerType: "touch",
    });
    pointer(canvas, "pointermove", 350, 120, {
      pointerId: 32,
      pointerType: "touch",
    });
    expect(h.state.zoom.value).toBeCloseTo(1);
    expect(h.state.scrollX).toBeCloseTo(50);
    expect(h.state.scrollY).toBeCloseTo(20);
    pointer(canvas, "pointermove", 650, 120, {
      pointerId: 32,
      pointerType: "touch",
    });
    expect(h.state.zoom.value).toBe(2);
    pointer(canvas, "pointermove", 600, 120, {
      pointerId: 32,
      pointerType: "touch",
    });
    expect(h.state.zoom.value).toBeCloseTo(1.8);
    pointer(canvas, "pointerup", 150, 120, {
      pointerId: 31,
      pointerType: "touch",
    });
    pointer(canvas, "pointerup", 600, 120, {
      pointerId: 32,
      pointerType: "touch",
    });
    expect(live()).toHaveLength(0);
  });
  it.each([0.5, 1, 2])(
    "converts provisional single-touch ink to a pinch at zoom %s without leaving a stroke or undo entry",
    async (zoom) => {
      const { container } = await render(
        <Fcboard UIOptions={{ unifiedToolbar: true }} />,
      );
      const canvas = container.querySelector("canvas.interactive")!;
      act(() => {
        API.setAppState({
          multiStroke: false,
          penMode: true,
          zoom: { value: getNormalizedZoom(zoom) },
        });
        h.app.setActiveTool({ type: "freedraw" });
      });
      const touch = (type: string, id: number, x: number, y: number) =>
        pointer(canvas, type, x, y, { pointerId: id, pointerType: "touch" });
      touch("pointerdown", 71, 100, 100);
      touch("pointermove", 71, 120, 100);
      expect(live()).toHaveLength(1);
      touch("pointerdown", 72, 320, 100);
      expect(live()).toHaveLength(0);
      touch("pointermove", 72, 220, 100);
      expect(h.state.zoom.value).toBeCloseTo(Math.max(0.5, zoom / 2));
      const beforeThird = h.state.zoom.value;
      touch("pointerdown", 73, 120, 300);
      expect(h.state.zoom.value).toBe(beforeThird);
      touch("pointermove", 73, 120, 500);
      expect(h.state.zoom.value).toBeGreaterThan(beforeThird);
      expect(live()).toHaveLength(0);
      for (const id of [73, 72, 71]) {
        touch("pointerup", id, 120, 100);
      }
      fireEvent.click(screen.getByTestId("button-undo"));
      expect(live()).toHaveLength(0);
      touch("pointerdown", 74, 150, 250);
      touch("pointermove", 74, 200, 250);
      touch("pointerup", 74, 210, 250);
      expect(live()).toHaveLength(1);
      fireEvent.click(screen.getByTestId("button-undo"));
      expect(live()).toHaveLength(0);
    },
  );
  it("uses every coalesced screen sample to lock single-touch writing at the APK threshold", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    act(() => {
      API.setAppState({ multiStroke: false });
      h.app.setActiveTool({ type: "freedraw" });
    });
    pointer(canvas, "pointerdown", 100, 100, { pointerType: "touch" });
    // Endpoint displacement is zero; the full travelled path is 40 pixels.
    pointer(canvas, "pointermove", 100, 100, {
      pointerType: "touch",
      getCoalescedEvents: () => [
        { clientX: 120, clientY: 100, pressure: 0.5 },
        { clientX: 100, clientY: 100, pressure: 0.5 },
      ],
    });
    pointer(canvas, "pointerdown", 300, 100, {
      pointerId: 2,
      pointerType: "touch",
    });
    pointer(canvas, "pointermove", 500, 100, {
      pointerId: 2,
      pointerType: "touch",
    });
    expect(h.state.zoom.value).toBe(1);
    expect(live()).toHaveLength(1);
    pointer(canvas, "pointerup", 500, 100, {
      pointerId: 2,
      pointerType: "touch",
    });
    pointer(canvas, "pointerup", 150, 100, { pointerType: "touch" });
    expect(live()).toHaveLength(1);
    expect((live()[0] as FcboardFreeDrawElement).points).toContainEqual([
      20, 0,
    ]);
    fireEvent.click(screen.getByTestId("button-undo"));
    expect(live()).toHaveLength(0);
  });
  it.each(["pointercancel", "lostpointercapture", "blur"])(
    "recovers single-touch writing after an early pinch is interrupted by %s",
    async (type) => {
      const { container } = await render(
        <Fcboard UIOptions={{ unifiedToolbar: true }} />,
      );
      const canvas = container.querySelector("canvas.interactive")!;
      act(() => {
        API.setAppState({ multiStroke: false });
        h.app.setActiveTool({ type: "freedraw" });
      });
      for (const id of [81, 82]) {
        pointer(canvas, "pointerdown", id * 4, 100, {
          pointerId: id,
          pointerType: "touch",
        });
      }
      if (type === "blur") {
        fireEvent(window, new Event(type));
      } else {
        pointer(canvas, type, 324, 100, {
          pointerId: 81,
          pointerType: "touch",
        });
      }
      pointer(canvas, "pointerup", 328, 100, {
        pointerId: 82,
        pointerType: "touch",
      });
      pointer(canvas, "pointerdown", 100, 300, {
        pointerId: 83,
        pointerType: "touch",
      });
      pointer(canvas, "pointermove", 200, 300, {
        pointerId: 83,
        pointerType: "touch",
      });
      pointer(canvas, "pointerup", 200, 300, {
        pointerId: 83,
        pointerType: "touch",
      });
      expect(live()).toHaveLength(1);
      expect(live()[0].width).toBeCloseTo(100);
    },
  );
  it("scales with three and four contacts, and rebases when fingers join or leave", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    act(() => {
      API.setAppState({
        scrollX: 0,
        scrollY: 0,
        zoom: { value: getNormalizedZoom(1) },
      });
      h.app.setActiveTool({ type: "hand" });
    });
    const touch = (type: string, id: number, x: number, y: number) =>
      pointer(canvas, type, x, y, { pointerId: id, pointerType: "touch" });
    const view = () => [h.state.zoom.value, h.state.scrollX, h.state.scrollY];
    touch("pointerdown", 31, 100, 100);
    touch("pointerdown", 32, 300, 100);
    const beforeThird = view();
    touch("pointerdown", 33, 100, 300);
    expect(view()).toEqual(beforeThird);
    touch("pointermove", 33, 100, 500);
    expect(h.state.zoom.value).toBeCloseTo(1.5);
    // HCanvas retains the initial center unless both first contacts move
    // together; moving only the third finger changes scale without translation.
    expect(100 / h.state.zoom.value - h.state.scrollX).toBeCloseTo(100);
    expect(200 / h.state.zoom.value - h.state.scrollY).toBeCloseTo(200);
    const beforeFourth = view();
    touch("pointerdown", 34, 500, 500);
    expect(view()).toEqual(beforeFourth);
    touch("pointermove", 34, 600, 500);
    const expanded = h.state.zoom.value;
    expect(expanded).toBeGreaterThan(1.5);
    const beforeLift = view();
    touch("pointerup", 34, 600, 500);
    touch("pointerup", 33, 100, 500);
    expect(view()).toEqual(beforeLift);
    touch("pointermove", 32, 250, 100);
    expect(h.state.zoom.value).toBeCloseTo(expanded * 0.75);
    touch("pointerup", 31, 100, 100);
    touch("pointerup", 32, 250, 100);
    expect(live()).toHaveLength(0);
  });

  it("reacquires a valid multi-finger baseline after coincident contacts separate", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    act(() => {
      API.setAppState({ zoom: { value: getNormalizedZoom(1) } });
      h.app.setActiveTool({ type: "hand" });
    });
    for (const id of [51, 52, 53]) {
      pointer(canvas, "pointerdown", 300, 300, {
        pointerId: id,
        pointerType: "touch",
      });
    }
    pointer(canvas, "pointermove", 400, 300, {
      pointerId: 53,
      pointerType: "touch",
    });
    expect(h.state.zoom.value).toBe(1);
    pointer(canvas, "pointermove", 500, 300, {
      pointerId: 53,
      pointerType: "touch",
    });
    expect(h.state.zoom.value).toBe(2);
    pointer(canvas, "pointermove", 480, 300, {
      pointerId: 53,
      pointerType: "touch",
    });
    expect(h.state.zoom.value).toBeCloseTo(1.8);
    for (const id of [51, 52, 53]) {
      pointer(canvas, "pointerup", 300, 300, {
        pointerId: id,
        pointerType: "touch",
      });
    }
  });

  it.each(["pointercancel", "lostpointercapture", "blur", "focus"])(
    "cleans gesture contacts on %s and allows the next single-finger drag",
    async (type) => {
      const { container } = await render(
        <Fcboard UIOptions={{ unifiedToolbar: true }} />,
      );
      const canvas = container.querySelector("canvas.interactive")!;
      act(() => {
        API.setAppState({
          scrollX: 0,
          scrollY: 0,
          zoom: { value: getNormalizedZoom(1) },
        });
        h.app.setActiveTool({ type: "hand" });
      });
      for (const id of [61, 62, 63]) {
        pointer(canvas, "pointerdown", 100 + (id - 61) * 100, 100, {
          pointerId: id,
          pointerType: "touch",
        });
      }
      if (type === "blur" || type === "focus") {
        fireEvent(window, new Event(type));
      } else {
        pointer(canvas, type, 100, 100, {
          pointerId: 61,
          pointerType: "touch",
        });
      }
      pointer(canvas, "pointermove", 900, 900, {
        pointerId: 61,
        pointerType: "touch",
      });
      expect(h.state.zoom.value).toBe(1);
      expect(h.state.scrollX).toBe(0);
      expect(h.state.scrollY).toBe(0);
      for (const id of [62, 63]) {
        pointer(document.body, "pointerup", 200, 100, {
          pointerId: id,
          pointerType: "touch",
        });
      }
      pointer(canvas, "pointerdown", 100, 100, {
        pointerId: 64,
        pointerType: "touch",
      });
      pointer(canvas, "pointermove", 150, 120, {
        pointerId: 64,
        pointerType: "touch",
      });
      pointer(canvas, "pointerup", 150, 120, {
        pointerId: 64,
        pointerType: "touch",
      });
      expect(h.state.scrollX).toBeCloseTo(50);
      expect(h.state.scrollY).toBeCloseTo(20);
      expect(live()).toHaveLength(0);
    },
  );

  it("switches tools through icon taps after Escape closes pen properties", async () => {
    await render(
      <Fcboard handleKeyboardGlobally UIOptions={{ unifiedToolbar: true }} />,
    );
    const tap = (label: string) => {
      const button = screen.getByRole("button", { name: label });
      const target = button.querySelector("svg path") || button;
      pointer(target, "pointerdown", 10, 10);
      expect(target.isConnected).toBe(true);
      fireEvent.mouseDown(target);
      expect(target.isConnected).toBe(true);
      act(() => button.focus());
      expect(target.isConnected).toBe(true);
      pointer(target, "pointerup", 10, 10);
      fireEvent.mouseUp(target);
      expect(target.isConnected).toBe(true);
      fireEvent.click(target, { detail: 1 });
    };
    tap(t("fcboard.pen"));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.keyUp(document.activeElement!, { key: "Escape" });
    expect(h.state.activeTool.type).toBe("freedraw");
    tap(t("fcboard.eraser"));
    expect(h.state.activeTool.type).toBe("eraser");
    expect(screen.getByLabelText(t("fcboard.eraser_settings"))).toBeVisible();
    tap(t("fcboard.toolbox"));
    expect(
      screen.getByRole("dialog", { name: t("fcboard.toolbox") }),
    ).toBeVisible();
  });
  it("dismisses tool settings with Escape without cancelling the selected tool", async () => {
    await render(
      <Fcboard handleKeyboardGlobally UIOptions={{ unifiedToolbar: true }} />,
    );
    const eraser = screen.getByRole("button", { name: t("fcboard.eraser") });
    fireEvent.click(eraser);
    fireEvent.keyDown(screen.getByLabelText(t("fcboard.eraser_settings")), {
      key: "Escape",
    });
    expect(
      screen.queryByLabelText(t("fcboard.eraser_settings")),
    ).not.toBeInTheDocument();
    expect(h.state.activeTool.type).toBe("eraser");
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.toolbox") }));
    fireEvent.keyDown(
      screen.getByRole("dialog", { name: t("fcboard.toolbox") }),
      {
        key: "Escape",
      },
    );
    expect(
      screen.queryByRole("dialog", { name: t("fcboard.toolbox") }),
    ).not.toBeInTheDocument();
    expect(h.state.activeTool.type).toBe("eraser");
  });
  it("dismisses anchored tool settings when hiding the toolbar and keeps them dismissed after restoring it", async () => {
    await render(<Fcboard UIOptions={{ unifiedToolbar: true }} />);
    API.setAppState({ toolbarCollapseEnabled: true });
    act(() => h.app.setActiveTool({ type: "freedraw" }));
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    expect(
      screen.getByRole("dialog", {
        name: t("fcboard.pen_and_object_properties"),
      }),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.hide_toolbar") }),
    );
    expect(
      screen.queryByRole("dialog", {
        name: t("fcboard.pen_and_object_properties"),
      }),
    ).not.toBeInTheDocument();
    time += 400;
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.show_toolbar") }),
    );
    expect(
      screen.queryByRole("dialog", {
        name: t("fcboard.pen_and_object_properties"),
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.eraser") }));
    expect(
      screen.getByLabelText(t("fcboard.eraser_settings")),
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.hide_toolbar") }),
    );
    expect(
      screen.queryByLabelText(t("fcboard.eraser_settings")),
    ).not.toBeInTheDocument();
    time += 400;
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.show_toolbar") }),
    );
    expect(
      screen.queryByLabelText(t("fcboard.eraser_settings")),
    ).not.toBeInTheDocument();
  });
  it("clears only after the eraser slider reaches its end, preserves the board, and restores content with one undo", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    API.setAppState({
      viewBackgroundColor: "#123d32",
      currentItemPenMode: "brush",
    });
    draw(canvas);
    const eraser = screen.getByRole("button", { name: t("fcboard.eraser") });
    fireEvent.click(eraser);
    const slider = screen.getByRole("slider", {
      name: t("fcboard.slide_to_clear_this_board"),
    });
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 156, 48),
    );
    const press = (clientX: number) =>
      fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX });
    const release = (clientX: number) =>
      fireEvent.pointerUp(slider, { pointerId: 1, clientX });
    press(140);
    release(150);
    expect(live()).toHaveLength(1);
    press(19);
    release(110);
    expect(live()).toHaveLength(1);
    press(19);
    release(140);
    expect(live()).toHaveLength(0);
    expect(h.state.viewBackgroundColor).toBe("#123d32");
    expect(h.state.currentItemPenMode).toBe("brush");
    fireEvent.click(screen.getByTestId("button-undo"));
    expect(live()).toHaveLength(1);
  });
  it("shows only two physical pen types in dual mode and restores the full menu for a functional pen", async () => {
    await render(<Fcboard UIOptions={{ unifiedToolbar: true }} />);
    act(() => {
      h.app.api.updateScene({ appState: { whiteboardDualPen: true } });
      h.app.setActiveTool({ type: "freedraw" });
    });
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    const types = screen.getByRole("group", { name: t("fcboard.pen_type") });
    expect(within(types).getAllByRole("button")).toHaveLength(2);
    const width = screen.getByRole("slider", {
      name: t("fcboard.pen_thickness"),
    });
    expect(width).toHaveValue("2");
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.thick_pen") }),
    );
    expect(width).toHaveValue("4");
    expect(h.state.currentItemStrokeColor).toBe("#ff0000");
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.fine_pen") }),
    );
    expect(width).toHaveValue("2");
    act(() =>
      h.app.api.updateScene({ appState: { currentItemInkAssist: "function" } }),
    );
    expect(h.state.whiteboardDualPen).toBe(false);
    expect(within(types).getAllByRole("button")).toHaveLength(12);
  });
  it("shows twelve pens together and retains independent quick tip settings", async () => {
    await render(<Fcboard UIOptions={{ unifiedToolbar: true }} />);
    act(() => h.app.setActiveTool({ type: "freedraw" }));
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    const types = screen.getByRole("group", { name: t("fcboard.pen_type") });
    expect(within(types).getAllByRole("button")).toHaveLength(12);
    expect(
      screen.queryByRole("button", { name: t("fcboard.next_page") }),
    ).toBeNull();
    const slider = screen.getByRole("slider", {
      name: t("fcboard.pen_thickness"),
    });
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.fine_pen") }),
    );
    const fineWidth = h.state.currentItemStrokeWidth;
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.thick_pen") }),
    );
    fireEvent.change(slider, { target: { value: "12" } });
    const thickWidth = h.state.currentItemStrokeWidth;
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.fine_pen") }),
    );
    expect(h.state.currentItemStrokeWidth).toBe(fineWidth);
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.thick_pen") }),
    );
    expect(h.state.currentItemStrokeWidth).toBe(thickWidth);
    fireEvent.click(
      within(types).getByRole("button", { name: t("fcboard.function_pen") }),
    );
    expect(h.state.currentItemInkAssist).toBe("function");
    expect(types).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.fountain") }),
    );
    expect(h.state.currentItemPenMode).toBe("brush");
    expect(h.state.currentItemInkAssist).toBeUndefined();
    expect(document.querySelector(".fc-factory-pen-settings")).toBeNull();
    expect(live()).toHaveLength(0);
  });

  it("uses the shared wheel and opacity bar for real writing without closing the parent menu", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    act(() => h.app.setActiveTool({ type: "freedraw" }));
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    const custom = screen.getByRole("button", {
      name: t("fcboard.custom_pen_colour"),
    });
    fireEvent.click(custom);
    const wheel = screen.getByRole("slider", {
      name: t("fcboard.custom_colour"),
    });
    fireEvent.keyDown(wheel, { key: "ArrowRight" });
    expect(h.state.currentItemStrokeColor).not.toBe("#000000");
    expect(h.state.currentItemInkGradient).toBeUndefined();
    fireEvent.change(
      screen.getByRole("slider", { name: t("labels.opacity") }),
      { target: { value: "35" } },
    );
    expect(h.state.currentItemOpacity).toBe(35);
    fireEvent.keyDown(wheel, { key: "Escape" });
    expect(
      screen.queryByRole("slider", { name: t("labels.opacity") }),
    ).toBeNull();
    expect(document.querySelector(".fc-factory-pen-settings")).not.toBeNull();
    const color = h.state.currentItemStrokeColor;
    draw(canvas);
    expect(live().at(-1)).toMatchObject({
      strokeColor: color,
      opacity: 35,
      customData: { fcInk: { subpixel: true } },
    });
  });

  it("offers working fountain, highlighter, dashed and rainbow pens without replacing the canvas", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    act(() => h.app.setActiveTool({ type: "freedraw" }));
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.highlighter") }),
    );
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    fireEvent.change(
      screen.getByRole("slider", { name: t("fcboard.pen_thickness") }),
      {
        target: { value: "10" },
      },
    );
    draw(canvas);
    expect(live()[0].opacity).toBe(43);
    expect(live()[0].strokeWidth).toBe(10);
    expect(live()[0].customData?.fcInk.pen).toBe("highlighter");
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.dashed_pen") }),
    );
    draw(canvas);
    expect(live().at(-1)!.strokeStyle).toBe("dashed");
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.fountain") }),
    );
    draw(canvas);
    expect(live().at(-1)!.customData?.fcInk.pen).toBe("brush");
    expect(live().at(-1)!.opacity).toBe(100);
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.pen") }));
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.rainbow_pen") }),
    );
    API.setAppState({ width: 1000, zoom: { value: getNormalizedZoom(2) } });
    draw(canvas);
    const rainbow = live().at(-1)!;
    expect(rainbow.customData?.fcInk.pen).toBe("rainbow");
    expect(rainbow.customData?.fcInk.rainbow.width).toBe(500);
    expect(rainbow.strokeStyle).toBe("solid");
  });

  it("keeps committed single-touch writing when another contact joins", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    API.setAppState({ multiStroke: false });
    act(() => h.app.setActiveTool({ type: "freedraw" }));
    const zoom = h.state.zoom.value;
    pointer(canvas, "pointerdown", 100, 200, {
      pointerType: "touch",
      pointerId: 1,
    });
    pointer(canvas, "pointermove", 150, 200, {
      pointerType: "touch",
      pointerId: 1,
    });
    pointer(canvas, "pointerdown", 100, 300, {
      pointerType: "touch",
      pointerId: 2,
    });
    pointer(canvas, "pointermove", 400, 200, {
      pointerType: "touch",
      pointerId: 1,
    });
    pointer(canvas, "pointermove", 600, 300, {
      pointerType: "touch",
      pointerId: 2,
    });
    pointer(canvas, "pointerup", 600, 300, {
      pointerType: "touch",
      pointerId: 2,
    });
    pointer(canvas, "pointerup", 400, 200, {
      pointerType: "touch",
      pointerId: 1,
    });
    expect(live()).toHaveLength(1);
    expect(live()[0].width).toBe(300);
    expect(h.state.zoom.value).toBe(zoom);
  });
  it.each([false, true])(
    "undoes each completed stroke separately with batched lifts: %s",
    async (batched) => {
      const { container } = await render(
        <Fcboard UIOptions={{ unifiedToolbar: true }} />,
      );
      const canvas = container.querySelector("canvas.interactive")!;
      act(() => h.app.setActiveTool({ type: "freedraw" }));
      expect(
        screen.queryByRole("button", {
          name: t("fcboard.multi_touch_writing"),
        }),
      ).toBeNull();
      const zoom = h.state.zoom.value;
      pointer(canvas, "pointerdown", 100, 200, {
        pointerType: "touch",
        pointerId: 1,
      });
      pointer(canvas, "pointerdown", 100, 300, {
        pointerType: "touch",
        pointerId: 2,
        isPrimary: false,
      });
      pointer(canvas, "pointermove", 400, 200, {
        pointerType: "touch",
        pointerId: 1,
      });
      pointer(canvas, "pointermove", 300, 300, {
        pointerType: "touch",
        pointerId: 2,
        isPrimary: false,
      });
      const finishBoth = () => {
        pointer(canvas, "pointerup", 400, 200, {
          pointerType: "touch",
          pointerId: 1,
        });
        pointer(canvas, "pointermove", 500, 300, {
          pointerType: "touch",
          pointerId: 2,
          isPrimary: false,
        });
        pointer(canvas, "pointerup", 500, 300, {
          pointerType: "touch",
          pointerId: 2,
          isPrimary: false,
        });
      };
      if (batched) {
        act(finishBoth);
      } else {
        finishBoth();
      }
      expect(h.state.zoom.value).toBe(zoom);
      expect(live()).toHaveLength(2);
      expect(live().map((el) => el.width)).toEqual([300, 400]);
      fireEvent.click(screen.getByTestId("button-undo"));
      expect(live()).toHaveLength(1);
      expect(live()[0].width).toBe(300);
      time += 400;
      fireEvent.click(screen.getByTestId("button-undo"));
      expect(live()).toHaveLength(0);
      fireEvent.click(screen.getByTestId("button-redo"));
      expect(live()).toHaveLength(1);
      expect(live()[0].width).toBe(300);
      time += 400;
      fireEvent.click(screen.getByTestId("button-redo"));
      expect(live()).toHaveLength(2);
    },
  );

  it("cancels only the affected contact while another user keeps writing", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    API.setAppState({ multiStroke: true });
    act(() => h.app.setActiveTool({ type: "freedraw" }));
    pointer(canvas, "pointerdown", 100, 200, {
      pointerType: "touch",
      pointerId: 1,
    });
    pointer(canvas, "pointerdown", 100, 300, {
      pointerType: "touch",
      pointerId: 2,
    });
    pointer(canvas, "pointercancel", 100, 200, {
      pointerType: "touch",
      pointerId: 1,
    });
    pointer(canvas, "pointermove", 400, 300, {
      pointerType: "touch",
      pointerId: 2,
    });
    pointer(canvas, "pointerup", 400, 300, {
      pointerType: "touch",
      pointerId: 2,
    });
    expect(live()).toHaveLength(1);
    expect(live()[0].width).toBe(300);
    fireEvent.click(screen.getByTestId("button-undo"));
    expect(live()).toHaveLength(0);
  });

  it("uses the host device calibration without persisting it as a drawing preference", async () => {
    const { container } = await render(
      <Fcboard
        UIOptions={{
          unifiedToolbar: true,
          inkProfile: {
            hardPenWidth: 4 / 3,
            brushPenWidth: 5,
            eraserSize: 50,
            palmThreshold: 80 / 3,
          },
        }}
      />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    draw(canvas);
    expect(live()[0].strokeWidth).toBeCloseTo(
      ((h.state.currentItemStrokeWidth / DEFAULT_ELEMENT_PROPS.strokeWidth) *
        4) /
        3,
    );
    pointer(canvas, "pointerdown", 250, 200, {
      pointerType: "touch",
      width: 30,
      height: 30,
    });
    expect(live()).toHaveLength(2);
    expect(h.state.activeTool.type).toBe("freedraw");
    pointer(canvas, "pointerup", 250, 200);
  });
  it("erases only the middle of handwriting and undoes the entire eraser gesture once", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    draw(canvas);
    expect(live()).toHaveLength(1);
    act(() => h.app.setActiveTool({ type: "eraser" }));
    pointer(canvas, "pointerdown", 250, 180);
    pointer(canvas, "pointermove", 250, 220);
    pointer(canvas, "pointerup", 250, 220);
    expect(live()).toHaveLength(2);
    expect(live().every((element) => element.type === "freedraw")).toBe(true);
    expect(container.querySelector(".fc-eraser-preview")).toBeNull();
    fireEvent.click(screen.getByTestId("button-undo"));
    expect(live()).toHaveLength(1);
    const restored = live()[0];
    expect(restored.type === "freedraw" && restored.points.at(-1)![0]).toBe(
      300,
    );
    fireEvent.click(screen.getByTestId("button-redo"));
    expect(live()).toHaveLength(2);
  });
  it("uses a large touch contact to erase temporarily and cancels safely", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    draw(canvas);
    pointer(canvas, "pointerdown", 250, 200, {
      pointerType: "touch",
      width: 70,
      height: 80,
    });
    expect(live()).toHaveLength(2);
    expect(h.state.activeTool.type).toBe("freedraw");
    pointer(canvas, "pointercancel", 250, 200, {
      pointerType: "touch",
      width: 70,
      height: 80,
    });
    expect(live()).toHaveLength(1);
    expect(container.querySelector(".fc-eraser-preview")).toBeNull();
    pointer(canvas, "pointerdown", 250, 200, {
      pointerType: "touch",
      width: 70,
      height: 80,
    });
    pointer(canvas, "pointerup", 250, 200, {
      pointerType: "touch",
      width: 70,
      height: 80,
    });
    expect(live()).toHaveLength(2);
    expect(h.state.activeTool.type).toBe("freedraw");
  });
  it("starts palm erasing while another pen is down, preserves that handwriting and ignores its late lift", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    draw(canvas);
    pointer(canvas, "pointerdown", 100, 400, {
      pointerId: 2,
      pointerType: "pen",
    });
    pointer(canvas, "pointermove", 200, 400, {
      pointerId: 2,
      pointerType: "pen",
    });
    pointer(canvas, "pointerdown", 250, 200, {
      pointerId: 3,
      pointerType: "touch",
      width: 70,
      height: 80,
    });
    expect(container.querySelector(".fc-eraser-preview")).not.toBeNull();
    pointer(canvas, "pointerup", 250, 200, {
      pointerId: 3,
      pointerType: "touch",
      width: 70,
      height: 80,
    });
    const completed = live();
    expect(completed.filter((element) => element.y === 400)).toHaveLength(1);
    expect(completed.filter((element) => element.y === 200)).toHaveLength(2);
    pointer(canvas, "pointerup", 500, 400, {
      pointerId: 2,
      pointerType: "pen",
    });
    expect(live()).toEqual(completed);
    fireEvent.click(screen.getByTestId("button-undo"));
    expect(live()).toHaveLength(2);
    expect(live().filter((element) => element.y === 400)).toHaveLength(1);
  });

  it.each(
    (["freedraw", "eraser", "selection", "lasso"] as const).flatMap((tool) =>
      (["stroke", "object"] as const).map((mode) => [tool, mode] as const),
    ),
  )(
    "palm erases inserted text while %s is active in %s mode and supports cancel and undo",
    async (tool, mode) => {
      const { container } = await render(
        <Fcboard UIOptions={{ unifiedToolbar: true }} />,
      );
      const canvas = container.querySelector("canvas.interactive")!;
      const text = API.createElement({
        type: "text",
        x: 200,
        y: 200,
        text: "AI title",
      });
      API.updateScene({
        elements: [text],
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
      act(() => {
        API.setAppState({ eraserMode: mode });
        h.app.setActiveTool({ type: tool });
      });
      const contact = { pointerType: "touch", width: 70, height: 80 };
      pointer(canvas, "pointerdown", 210, 210, contact);
      expect(live()).toHaveLength(0);
      pointer(canvas, "pointercancel", 210, 210, contact);
      expect(live().map((element) => element.id)).toEqual([text.id]);
      pointer(canvas, "pointerdown", 210, 210, contact);
      pointer(canvas, "pointerup", 210, 210, contact);
      expect(live()).toHaveLength(0);
      fireEvent.click(screen.getByTestId("button-undo"));
      expect(live().map((element) => element.id)).toEqual([text.id]);
    },
  );
  it("uses the visible object eraser footprint at its edge and restores the whole object with undo", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    const line = API.createElement({
      type: "line",
      x: 100,
      y: 200,
      points: [pointFrom(0, 0), pointFrom(300, 0)],
    });
    API.updateScene({
      elements: [line],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    act(() => {
      API.setAppState({ eraserMode: "object", eraserSize: 80 });
      h.app.setActiveTool({ type: "eraser" });
    });
    pointer(canvas, "pointerdown", 250, 240);
    expect(container.querySelector(".fc-eraser-preview")).not.toBeNull();
    pointer(canvas, "pointerup", 250, 240);
    expect(live()).toHaveLength(0);
    fireEvent.click(screen.getByTestId("button-undo"));
    expect(live().map((element) => element.id)).toEqual([line.id]);
  });
  it("keeps coalesced handwriting samples and a consistent screen width across zoom and DPR", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    for (const [zoom, dpr] of [
      [1, 1],
      [2, 2],
      [0.5, 3],
    ]) {
      vi.stubGlobal("devicePixelRatio", dpr);
      API.setAppState({ zoom: { value: getNormalizedZoom(zoom) } });
      act(() => h.app.setActiveTool({ type: "freedraw" }));
      pointer(canvas, "pointerdown", 100, 200);
      pointer(canvas, "pointermove", 160, 220, {
        getCoalescedEvents: () => [
          { clientX: 120, clientY: 205, pressure: 0.5 },
          { clientX: 140, clientY: 215, pressure: 0.5 },
        ],
      });
      pointer(canvas, "pointerup", 160, 220);
      const ink = live().at(-1)!;
      expect(ink.type).toBe("freedraw");
      if (ink.type !== "freedraw") {
        throw new Error("Expected ink");
      }
      expect(ink.points.length).toBeGreaterThanOrEqual(4);
      expect(ink.strokeWidth * zoom).toBeCloseTo(
        (h.state.currentItemStrokeWidth / DEFAULT_ELEMENT_PROPS.strokeWidth) *
          4,
      );
      expect(ink.customData?.fcInk.pen).toBe("hard");
    }
    vi.unstubAllGlobals();
  });

  it("promotes a growing touch contact to an eraser without retaining its initial false pen mark", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    draw(canvas);
    pointer(canvas, "pointerdown", 250, 200, {
      pointerType: "touch",
      width: 8,
      height: 8,
    });
    pointer(canvas, "pointermove", 250, 205, {
      pointerType: "touch",
      width: 70,
      height: 80,
    });
    pointer(canvas, "pointerup", 250, 205, {
      pointerType: "touch",
      width: 70,
      height: 80,
    });
    expect(live()).toHaveLength(2);
    expect(h.state.newElement).toBeNull();
    expect(h.state.activeTool.type).toBe("freedraw");
    fireEvent.click(screen.getByTestId("button-undo"));
    expect(live()).toHaveLength(1);
  });

  it("erases immediately with a stylus barrel button and preserves the writing tool", async () => {
    const { container } = await render(
      <Fcboard UIOptions={{ unifiedToolbar: true }} />,
    );
    const canvas = container.querySelector("canvas.interactive")!;
    draw(canvas);
    pointer(canvas, "pointerdown", 250, 200, {
      pointerType: "pen",
      button: 2,
      buttons: 2,
    });
    pointer(canvas, "pointerup", 250, 200, { pointerType: "pen" });
    expect(live()).toHaveLength(2);
    expect(h.state.activeTool.type).toBe("freedraw");
  });
});

it("erases only the circled handwriting segment on lift with one undo and preserves the rest of its group", async () => {
  const { container } = await render(
    <Fcboard UIOptions={{ unifiedToolbar: true }} />,
  );
  const canvas = container.querySelector("canvas.interactive")!;
  const source = {
    ...API.createElement({
      type: "freedraw",
      x: 100,
      y: 200,
      points: [pointFrom(0, 0), pointFrom(400, 0)],
      strokeWidth: 4,
      groupIds: ["writing"],
    }),
    customData: {
      fcInk: { version: 2, pen: "hard", unit: 1, centerline: true },
    },
  };
  const neighbor = {
    ...API.createElement({
      type: "freedraw",
      x: 100,
      y: 400,
      points: [pointFrom(0, 0), pointFrom(400, 0)],
      groupIds: ["writing"],
    }),
  };
  API.updateScene({
    elements: [source, neighbor],
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  act(() => {
    API.setAppState({ eraserMode: "region" });
    h.app.setActiveTool({ type: "eraser" });
  });
  const circle = () => {
    pointer(canvas, "pointerdown", 220, 170);
    pointer(canvas, "pointermove", 280, 170);
    pointer(canvas, "pointermove", 280, 230);
    pointer(canvas, "pointermove", 220, 230);
  };
  circle();
  expect(live()).toEqual([source, neighbor]);
  pointer(canvas, "pointercancel", 220, 170);
  expect(live()).toEqual([source, neighbor]);
  circle();
  pointer(canvas, "pointerup", 220, 170);
  expect(live()).toHaveLength(3);
  expect(live()[0]).toMatchObject({
    id: source.id,
    x: 100,
    width: 120,
    isDeleted: false,
  });
  expect(live()[1]).toMatchObject({ x: 280, width: 220, isDeleted: false });
  expect(live()[2]).toBe(neighbor);
  expect(source.points).toHaveLength(2);
  fireEvent.click(screen.getByTestId("button-undo"));
  expect(live()).toHaveLength(2);
  expect((live()[0] as FcboardFreeDrawElement).points).toEqual(source.points);
});

it("erases an enclosed object only on lift, cancels safely and restores it with undo", async () => {
  const { container } = await render(
    <Fcboard UIOptions={{ unifiedToolbar: true }} />,
  );
  const canvas = container.querySelector("canvas.interactive")!;
  const inside = API.createElement({
    type: "rectangle",
    x: 200,
    y: 200,
    width: 50,
    height: 50,
  });
  const outside = API.createElement({
    type: "rectangle",
    x: 600,
    y: 200,
    width: 50,
    height: 50,
  });
  API.updateScene({
    elements: [inside, outside],
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  act(() => {
    API.setAppState({ eraserMode: "region" });
    h.app.setActiveTool({ type: "eraser" });
  });
  const circle = () => {
    pointer(canvas, "pointerdown", 150, 150);
    pointer(canvas, "pointermove", 300, 150);
    pointer(canvas, "pointermove", 300, 300);
    pointer(canvas, "pointermove", 150, 300);
    pointer(canvas, "pointermove", 150, 150);
  };
  circle();
  expect(live().map((element) => element.id)).toEqual([inside.id, outside.id]);
  pointer(canvas, "pointercancel", 150, 150);
  expect(live()).toHaveLength(2);
  circle();
  pointer(canvas, "pointerup", 150, 150);
  expect(live().map((element) => element.id)).toEqual([outside.id]);
  fireEvent.click(screen.getByTestId("button-undo"));
  expect(live().map((element) => element.id)).toEqual([inside.id, outside.id]);
});
