import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { Capacitor } from "@capacitor/core";
import { Fcboard, convertToFcboardElements } from "@fcboard/fcboard";
import { t } from "@fcboard/fcboard/i18n";
import { render as renderEditor } from "@fcboard/fcboard/tests/test-utils";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { classroomCommands } from "./commands";
import { nativeProtocols } from "./nativeProjection";
import { ScreenProjection } from "./ScreenProjection";
import { render } from "./test/render";
import { BoardBook } from "./boards";
import { ToolWindows } from "./FloatingToolWindows";
import { toolWindows } from "./toolWindows";

const native = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  network: vi.fn(),
  watch: vi.fn(),
  disconnect: vi.fn(async () => {}),
}));

vi.mock("./projectionNetwork", () => ({
  projectionNetwork: { network: native.network },
}));

vi.mock("./nativeProjection", () => ({
  nativeProtocols: ["airplay", "dlna", "cast", "miracast", "castplus", "web"],
  nativeProjection: {
    start: native.start,
    stop: native.stop,
    disconnect: native.disconnect,
  },
  watchNativeProjection: (...args: unknown[]) => native.watch(...args),
}));

const api = {
  setSceneProjection: vi.fn(),
  onChange: () => () => {},
} as unknown as FcboardImperativeAPI;

afterEach(() => {
  vi.restoreAllMocks();
  native.start.mockReset();
  native.stop.mockReset();
});

it("reports unsupported startup from a browser", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("web");
  const view = render(<ScreenProjection api={api} />);
  try {
    await expect(
      classroomCommands.execute({ name: "projection.start" }),
    ).rejects.toThrow();
    expect(native.start).not.toHaveBeenCalled();
    expect(
      await classroomCommands.execute({ name: "projection.inspect" }),
    ).toMatchObject({ phase: "off" });
  } finally {
    view.unmount();
  }
});

it("waits for the receiver and for its real shutdown before reporting off", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  native.network.mockResolvedValue({
    address: "192.168.1.8",
    name: "Test",
    transport: "wifi",
  });
  let publish!: (value: unknown) => void;
  native.watch.mockImplementation((_session, status) => {
    publish = status;
    return () => {};
  });
  let ready!: () => void;
  native.start.mockImplementation(({ protocol }) =>
    protocol === "web"
      ? new Promise<void>((resolve) => {
          ready = () => {
            publish({
              web: {
                state: "waiting",
                url: "https://board.example/peer/index.html#cast/test",
                name: "WebRTC",
              },
            });
            resolve();
          };
        })
      : Promise.resolve(),
  );
  let finishStop!: () => void;
  native.stop.mockImplementation(({ protocol }) =>
    protocol === "web"
      ? new Promise<void>((resolve) => {
          finishStop = resolve;
        })
      : Promise.resolve(),
  );
  const view = render(<ScreenProjection api={api} />);
  try {
    let started!: Promise<unknown>;
    act(() => {
      started = classroomCommands.execute({ name: "projection.start" });
    });
    await waitFor(() => expect(ready).toBeDefined());
    expect(
      await classroomCommands.execute({ name: "projection.inspect" }),
    ).toMatchObject({ phase: "starting" });
    await act(async () => {
      ready();
    });
    await expect(started).resolves.toMatchObject({
      enabled: true,
      phase: "waiting",
    });
    let stopped!: Promise<unknown>;
    const completed = vi.fn();
    act(() => {
      stopped = classroomCommands
        .execute({ name: "projection.stop" })
        .then(completed);
    });
    await waitFor(() => expect(finishStop).toBeDefined());
    expect(completed).not.toHaveBeenCalled();
    expect(nativeProtocols).toHaveLength(6);
    await act(async () => {
      finishStop();
      await stopped;
    });
    expect(completed).toHaveBeenCalledWith({
      open: false,
      enabled: false,
      phase: "off",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    view.unmount();
  }
});

it("keeps the live ToolWindows projection across actual board changes, with canvas ink and fullscreen controls", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  native.network.mockResolvedValue({
    address: "192.168.1.8",
    name: "Test",
    transport: "wifi",
  });
  native.start.mockResolvedValue(undefined);
  native.stop.mockResolvedValue(undefined);
  const video = { width: 1920, height: 1080, position: vi.fn() };
  let display!: (
    protocol: "airplay",
    surface: typeof video,
    revision: number,
  ) => void;
  native.watch.mockImplementation((_session, status, _accept, callback) => {
    queueMicrotask(() =>
      status({
        web: {
          state: "waiting",
          url: "https://board.example/peer/index.html#cast/test",
          name: "WebRTC",
        },
      }),
    );
    display = callback;
    return () => {};
  });
  await renderEditor(<Fcboard UIOptions={{ unifiedToolbar: true }} />);
  const editor = window.h.app.api;
  act(() =>
    editor.updateScene({
      appState: { width: 960, height: 660, offsetLeft: 0, offsetTop: 0 },
    }),
  );
  const board = document.querySelector(".fcboard")!;
  vi.spyOn(board, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width: 960, height: 660 }),
  );
  const book = new BoardBook(
    editor,
    vi.fn(),
    async () => undefined,
    async () => {},
  );
  await act(async () => {
    await book.initialize();
  });
  const firstPage = book.value.active;
  const pages = classroomCommands.context("boards", () => ({
    active: book.value.active,
  }));
  const changes = book.subscribe(() => classroomCommands.changed("boards"));
  const view = render(
    <div className="fc-classroom">
      <ToolWindows api={editor} />
      <ScreenProjection api={editor} />
    </div>,
  );
  try {
    let starting!: Promise<unknown>;
    act(() => {
      starting = classroomCommands.execute({ name: "projection.start" });
    });
    await expect(starting).resolves.toMatchObject({ phase: "waiting" });
    act(() => display("airplay", video, 1));
    const window = toolWindows()[0];
    expect(window.projection?.video).toBe(video);
    expect(editor.getSceneElements()).toHaveLength(0);
    const handle = screen.getByRole("button", { name: t("fcboard.size") });
    const gesture = (type: string, x: number, y: number) =>
      fireEvent(
        handle,
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          pointerId: 1,
          isPrimary: true,
          button: 0,
          clientX: x,
          clientY: y,
        }),
      );
    gesture("pointerdown", 800, 500);
    gesture("pointermove", 880, 545);
    expect(editor.getSceneProjection?.()?.bounds.width).toBeCloseTo(
      window.bounds.width + 80,
    );
    gesture("pointerup", 880, 545);
    const resized = toolWindows()[0].bounds;
    expect(resized.width / resized.height).toBeCloseTo(16 / 9);
    await act(async () => {
      await book.create("Next board");
    });
    expect(toolWindows()[0]).toMatchObject({ id: window.id, bounds: resized });
    expect(native.disconnect).not.toHaveBeenCalled();
    expect(editor.getSceneProjection?.()).toMatchObject({
      video,
      bounds: resized,
      fullscreen: false,
    });
    const [ink] = convertToFcboardElements([
      { type: "text", text: "Projection ink", x: 300, y: 250 },
    ]);
    act(() => editor.updateScene({ elements: [ink] }));
    expect(editor.getSceneElements()).toEqual([ink]);
    await waitFor(() => {
      const drawing = (
        document
          .querySelector<HTMLCanvasElement>("canvas.static")!
          .getContext("2d") as unknown as {
          __getEvents: () => {
            type: string;
            props: { value?: unknown };
          }[];
        }
      ).__getEvents();
      const videoHole = drawing
        .map(
          ({ type, props }) =>
            type === "globalCompositeOperation" &&
            props.value === "destination-out",
        )
        .lastIndexOf(true);
      expect(videoHole).toBeGreaterThanOrEqual(0);
      // The text is painted from its cached canvas into the static layer.
      expect(
        drawing.slice(videoHole + 1).some(({ type }) => type === "drawImage"),
      ).toBe(true);
    });
    fireEvent.click(
      screen.getByRole("button", { name: t("projection.fullscreen") }),
    );
    expect(editor.getSceneProjection?.()?.fullscreen).toBe(true);
    expect(editor.getAppState().toolbarHidden).toBe(true);
    const tap = () =>
      act(() =>
        globalThis.window.dispatchEvent(
          new CustomEvent("fcboard:projection-tap", {
            detail: { owner: editor.id, clientX: 400, clientY: 300 },
          }),
        ),
      );
    tap();
    expect(editor.getAppState().toolbarHidden).toBe(false);
    tap();
    expect(editor.getAppState().toolbarHidden).toBe(true);
    await act(async () => {
      await book.switch(firstPage);
    });
    expect(editor.getAppState().toolbarHidden).toBe(true);
    expect(editor.getSceneProjection?.()?.fullscreen).toBe(true);
    tap();
    fireEvent.click(
      screen.getByRole("button", { name: t("projection.restore") }),
    );
    expect(editor.getSceneProjection?.()).toMatchObject({
      video,
      bounds: resized,
      fullscreen: false,
    });
    fireEvent.click(
      screen.getByRole("button", { name: t("projection.disconnect") }),
    );
    expect(native.disconnect).toHaveBeenCalledTimes(1);
    expect(toolWindows()).toEqual([]);
    expect(editor.getSceneProjection?.()).toBeUndefined();
  } finally {
    view.unmount();
    changes();
    pages();
    book.dispose();
  }
});
