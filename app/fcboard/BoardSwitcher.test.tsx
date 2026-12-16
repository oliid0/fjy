import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { convertToFcboardElements, exportToCanvas } from "@fcboard/fcboard";
import { getDefaultAppState } from "@fcboard/fcboard/appState";
import { t } from "@fcboard/fcboard/i18n";
import { TimerRendererContext } from "@fcboard/fcboard/components/InteractiveResourceFrame";
import { useEffect } from "react";

import type { AppState, FcboardImperativeAPI } from "@fcboard/fcboard/types";
import type { FcboardElement } from "@fcboard/element/types";

import { NativeToolbarItems } from "./NativeToolbarItems";
import { BoardSwitcher } from "./BoardSwitcher";
import { classroomCommands } from "./commands";
import { registerCanvasCommands } from "./canvasCommands";
import { render } from "./test/render";
import { ToolWindows } from "./FloatingToolWindows";
import { closeToolWindow, toolWindows } from "./toolWindows";
import { Calculator } from "./Calculator";
import { TimerObject, ToolTimer } from "./ToolTimer";

import type { ReactNode } from "react";

import type { Board, Workspace } from "./boards";

const persistence = vi.hoisted(() => ({ load: vi.fn(), save: vi.fn() }));
vi.mock("@fcboard/fcboard", async (original) => ({
  ...(await original<typeof import("@fcboard/fcboard")>()),
  ToolbarExtras: ({ children }: { children: ReactNode }) => children,
  exportToCanvas: vi.fn(),
}));
vi.mock("./boards", async (original) => {
  const actual = await original<typeof import("./boards")>();
  return {
    ...actual,
    BoardBook: class extends actual.BoardBook {
      constructor(
        api: FcboardImperativeAPI,
        failure: (error: unknown) => void,
      ) {
        super(
          api,
          failure,
          () => persistence.load(),
          (workspace) => persistence.save(workspace),
        );
      }
    },
  };
});

const page = (id: string): Board => ({
  id,
  name: id,
  elements: convertToFcboardElements([
    { type: "text", text: id, x: 10, y: 10 },
  ]),
  files: {},
  view: {
    scrollX: 0,
    scrollY: 0,
    zoom: { value: 1 as Board["view"]["zoom"]["value"] },
    viewBackgroundColor: "#fff",
  },
  updated: 1,
});
const setup = async (open = true) => {
  const workspace: Workspace = {
    active: "first",
    boards: [page("first"), page("second"), page("third")],
  };
  persistence.load.mockReset().mockResolvedValue(workspace);
  persistence.save.mockReset().mockResolvedValue(undefined);
  vi.mocked(exportToCanvas).mockImplementation(async () =>
    document.createElement("canvas"),
  );
  let elements: readonly FcboardElement[] = workspace.boards[0].elements;
  let state = {
    ...getDefaultAppState(),
    ...workspace.boards[0].view,
    isLoading: false,
    toolbarHidden: false,
    width: 1280,
    height: 720,
    selectedElementIds: {},
    currentItemStrokeColor: "#000",
  } as AppState;
  const listeners = new Set<
    (elements: readonly FcboardElement[], state: AppState) => void
  >();
  const canvasPress = new Set<() => void>();
  const api = {
    getAppState: () => state,
    getSceneElements: () => elements.filter((element) => !element.isDeleted),
    getSceneElementsIncludingDeleted: () => elements,
    getFiles: () => ({}),
    setActiveTool: vi.fn((tool) => {
      state = { ...state, activeTool: { ...state.activeTool, ...tool } };
    }),
    resetScene: vi.fn((options?: { elements?: readonly FcboardElement[] }) => {
      elements = options?.elements ?? [];
    }),
    addFiles: vi.fn(),
    history: { clear: vi.fn() },
    updateScene: (value: {
      elements?: readonly FcboardElement[];
      appState?: Partial<AppState>;
    }) => {
      if (value.elements) {
        elements = value.elements;
      }
      if (value.appState) {
        state = { ...state, ...value.appState };
      }
      listeners.forEach((listener) => listener(elements, state));
    },
    onCanvasPress: (listener: () => void) => {
      canvasPress.add(listener);
      return () => canvasPress.delete(listener);
    },
    onChange: (
      listener: (elements: readonly FcboardElement[], state: AppState) => void,
    ) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as FcboardImperativeAPI;
  const view = render(<BoardSwitcher api={api} />);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: t("fcboard.new_board") }),
    ).toBeEnabled(),
  );
  if (open) {
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.switch_board") }),
    );
    await screen.findByRole("dialog");
  }
  return {
    api,
    view,
    pressCanvas: () => canvasPress.forEach((listener) => listener()),
  };
};
afterEach(() => {
  act(() => toolWindows().forEach(({ id }) => closeToolWindow(id)));
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("does not rasterize page cards while writing with the picker closed", async () => {
  const { api, view } = await setup(false);
  vi.mocked(exportToCanvas).mockClear();
  vi.useFakeTimers();
  try {
    act(() => api.updateScene({ elements: page("writing").elements }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(exportToCanvas).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    view.unmount();
  }
});

it("dismisses the page picker when Android reports a canvas press", async () => {
  const { pressCanvas, view } = await setup();
  try {
    act(pressCanvas);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  } finally {
    view.unmount();
  }
});

it("shows original edit controls only in selection mode, defaults to all pages and forwards only chosen IDs in page order", async () => {
  const save = vi.fn();
  const stop = classroomCommands.register("board.saveFile", "@test", save);
  const { view } = await setup();
  try {
    expect(
      screen.queryByRole("button", { name: t("fcboard.save_selected") }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: t("fcboard.share_selected") }),
    ).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.board_edit") }),
    );
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    screen.getAllByRole("checkbox").forEach((box) => expect(box).toBeChecked());
    expect(
      screen.queryByRole("button", {
        name: t("fcboard.board_drag_page", { page: 1 }),
      }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: t("labels.selectAll") }),
    );
    expect(
      screen.getByRole("button", { name: t("fcboard.save_selected") }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: t("labels.delete") }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: t("fcboard.board_select_page", { page: 3 }),
      }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: t("fcboard.board_select_page", { page: 1 }),
      }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.save_selected") }),
    );
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({ ids: ["first", "third"] }),
    );
    expect(save.mock.calls[0][0].signal).toBeInstanceOf(AbortSignal);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  } finally {
    view.unmount();
    stop();
  }
});

it("keeps normal page switching in the open list and immediately persists independent handle sorting without resetting stroke undo", async () => {
  const { api, view } = await setup();
  try {
    fireEvent.click(
      screen.getByRole("button", {
        name: t("fcboard.switch_to_name", { name: "second" }),
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", {
          name: t("fcboard.switch_to_name", { name: "second" }),
        }),
      ).toHaveAttribute("aria-pressed", "true"),
    );
    expect(screen.getByRole("dialog")).toBeVisible();
    const resets = vi.mocked(api.resetScene).mock.calls.length;
    const history = vi.mocked(api.history.clear).mock.calls.length;
    fireEvent.keyDown(
      screen.getByRole("button", {
        name: t("fcboard.board_drag_page", { page: 2 }),
      }),
      { key: "ArrowUp" },
    );
    await waitFor(() =>
      expect(
        persistence.save.mock.lastCall?.[0].boards.map(
          (board: Board) => board.id,
        ),
      ).toEqual(["second", "first", "third"]),
    );
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "false"),
    );
    expect(
      within(screen.getByRole("list"))
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("data-board-id")),
    ).toEqual(["second", "first", "third"]);
    expect(api.resetScene).toHaveBeenCalledTimes(resets);
    expect(api.history.clear).toHaveBeenCalledTimes(history);
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.switch_board") }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.switch_board") }),
    );
    expect(screen.getByRole("dialog")).toBeVisible();
  } finally {
    view.unmount();
  }
});

it("cancels pointer sorting without a write and commits a drop once while keeping full previews free of name text", async () => {
  const { api, view } = await setup();
  try {
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    vi.stubGlobal("PointerEvent", MouseEvent);
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => items[2]),
    });
    const handle = screen.getByRole("button", {
      name: t("fcboard.board_drag_page", { page: 1 }),
    });
    fireEvent.pointerDown(handle, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(handle, { clientX: 20, clientY: 200 });
    expect(
      within(screen.getByRole("list")).getAllByRole("listitem").at(-1),
    ).toHaveAttribute("data-board-id", "first");
    fireEvent.pointerCancel(handle);
    expect(persistence.save).not.toHaveBeenCalled();
    expect(
      within(screen.getByRole("list")).getAllByRole("listitem")[0],
    ).toHaveAttribute("data-board-id", "first");
    fireEvent.pointerDown(handle, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(handle, { clientX: 20, clientY: 200 });
    fireEvent.pointerUp(handle);
    await waitFor(() =>
      expect(
        persistence.save.mock.lastCall?.[0].boards.map(
          (board: Board) => board.id,
        ),
      ).toEqual(["second", "third", "first"]),
    );
    await waitFor(() =>
      expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "false"),
    );
    expect(api.history.clear).not.toHaveBeenCalled();
    expect(api.resetScene).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    const preview = screen.getByRole("button", {
      name: t("fcboard.switch_to_name", { name: "first" }),
    });
    expect(preview.querySelector(".fc-board-thumbnail")).toHaveStyle({
      paddingTop: "56.25%",
    });
    await waitFor(() =>
      expect(preview.querySelector("canvas")).toHaveAttribute("role", "img"),
    );
    expect(preview.textContent).toBe("03");
  } finally {
    view.unmount();
  }
});

it("deletes selected pages as a real batch, offers actual restoration and exits selection without modifying page order on cancel", async () => {
  const { view } = await setup();
  try {
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.board_edit") }),
    );
    fireEvent.click(screen.getByRole("button", { name: t("buttons.cancel") }));
    expect(persistence.save).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: t("fcboard.board_edit") }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: t("fcboard.board_select_page", { page: 1 }),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: t("labels.delete") }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("list")).getAllByRole("listitem"),
      ).toHaveLength(1),
    );
    fireEvent.click(screen.getByRole("button", { name: t("buttons.undo") }));
    await waitFor(() =>
      expect(
        within(screen.getByRole("list")).getAllByRole("listitem"),
      ).toHaveLength(3),
    );
    expect(
      screen.queryByRole("button", { name: t("buttons.undo") }),
    ).toBeNull();
    expect(
      screen.getByRole("button", {
        name: t("fcboard.switch_to_name", { name: "first" }),
      }),
    ).toHaveAttribute("aria-pressed", "true");
  } finally {
    view.unmount();
  }
});

it("keeps the original list after persistence failure and cancels a pending destination switch when dismissed", async () => {
  const { api, view } = await setup();
  try {
    persistence.save.mockRejectedValueOnce(new Error("Disk full"));
    fireEvent.keyDown(
      screen.getByRole("button", {
        name: t("fcboard.board_drag_page", { page: 2 }),
      }),
      { key: "ArrowUp" },
    );
    expect(await screen.findByRole("alert")).toHaveTextContent("Disk full");
    expect(
      within(screen.getByRole("list")).getAllByRole("listitem")[0],
    ).toHaveAttribute("data-board-id", "first");
    let finish!: () => void;
    persistence.save.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: t("fcboard.switch_to_name", { name: "second" }),
      }),
    );
    await waitFor(() => expect(finish).toBeDefined());
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => finish());
    expect(api.getSceneElements()[0].id).toBe(
      (await persistence.load.mock.results[0].value).boards[0].elements[0].id,
    );
    expect(api.history.clear).not.toHaveBeenCalled();
    expect(api.resetScene).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  } finally {
    view.unmount();
  }
});

const NoteScene = ({ api }: { api: FcboardImperativeAPI }) => {
  useEffect(() => registerCanvasCommands(api), [api]);
  return (
    <TimerRendererContext.Provider value={TimerObject}>
      <NativeToolbarItems api={api} />
      <Calculator />
      <ToolTimer />
      <ToolWindows
        api={api}
        inkProfile={{
          hardPenWidth: 1.5,
          brushPenWidth: 8,
          eraserSize: 30,
          palmThreshold: 30,
        }}
      />
    </TimerRendererContext.Provider>
  );
};

it("keeps note ink local and retains all three floating tools across page changes", async () => {
  const { api, pressCanvas } = await setup();
  act(pressCanvas);
  const tools = render(<NoteScene api={api} />);
  fireEvent.click(
    screen.getAllByRole("button", { name: t("fcboard.sticky_notes") })[0],
  );
  const note = await waitFor(() => {
    const node = document.querySelector<HTMLCanvasElement>(
      ".fc-sticky-note canvas",
    );
    expect(node).not.toBeNull();
    return node!;
  });
  const context = {
    beginPath: vi.fn(),
    lineTo: vi.fn(),
    moveTo: vi.fn(),
    setTransform: vi.fn(),
    setLineDash: vi.fn(),
    stroke: vi.fn(),
  };
  vi.spyOn(note, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  note.setPointerCapture = vi.fn();
  vi.spyOn(note, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 300,
    bottom: 200,
    width: 300,
    height: 200,
    toJSON: () => ({}),
  });
  const pointer = (type: string, x: number, y: number) =>
    fireEvent(
      note,
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        pointerId: 1,
        button: 0,
        clientX: x,
        clientY: y,
      }),
    );
  const before = api.getSceneElements();
  pointer("pointerdown", 30, 40);
  pointer("pointermove", 90, 80);
  pointer("pointerup", 90, 80);
  pointer("pointermove", 120, 100);
  expect(context).toMatchObject({ lineWidth: 1.5 });
  expect(context.lineTo.mock.calls).toEqual([
    [30, 40],
    [90, 80],
  ]);
  expect(api.getSceneElements()).toEqual(before);
  const region = within(
    screen.getByRole("dialog", { name: t("fcboard.sticky_notes") }),
  );
  const bounds = toolWindows()[0].bounds;
  fireEvent.keyDown(region.getByRole("button", { name: t("buttons.close") }), {
    key: "ArrowLeft",
  });
  fireEvent.keyDown(region.getByRole("button", { name: t("fcboard.size") }), {
    key: "ArrowRight",
  });
  expect(toolWindows()[0].bounds).toMatchObject({
    x: bounds.x - 16,
    width: bounds.width + 16,
  });
  expect(context.lineTo.mock.calls).toEqual([
    [30, 40],
    [90, 80],
  ]);
  await act(async () => {
    await classroomCommands.execute({ name: "tools.calculator" });
    await classroomCommands.execute({
      name: "tools.timer",
      args: { action: "start", seconds: 300 },
    });
  });
  await act(async () =>
    classroomCommands.execute({ name: "board.switch", args: { id: "second" } }),
  );
  expect(document.querySelector(".fc-sticky-note canvas")).toBe(note);
  expect(
    screen.getByRole("group", { name: t("fcboard.calculatorUi.title") }),
  ).toBeVisible();
  expect(
    screen.getByRole("dialog", { name: t("fcboard.timer") }),
  ).toBeVisible();
  expect(
    await classroomCommands.execute({
      name: "tools.timer",
      args: { action: "read" },
    }),
  ).toMatchObject({ running: true });
  const pages = (await classroomCommands.execute({
    name: "board.pages",
  })) as Workspace;
  expect(
    pages.boards.every((page) =>
      page.elements.every(
        (element) => !element.customData?.fcInteractiveResource,
      ),
    ),
  ).toBe(true);
  expect(
    api
      .getSceneElements()
      .some((item) => item.type === "text" && item.text === "second"),
  ).toBe(true);
  fireEvent.click(
    screen.getAllByRole("button", { name: t("fcboard.sticky_notes") })[0],
  );
  const secondNote = await waitFor(() => {
    const notes = screen.getAllByRole("dialog", {
      name: t("fcboard.sticky_notes"),
    });
    expect(notes).toHaveLength(2);
    return notes.find((dialog) => !dialog.contains(note))!;
  });
  const blank = secondNote.querySelector("canvas")!;
  expect(blank).toBeInstanceOf(HTMLCanvasElement);
  const empty = document.createElement("canvas");
  empty.width = blank.width;
  empty.height = blank.height;
  expect(blank.toDataURL()).toBe(empty.toDataURL());
  fireEvent.click(
    within(secondNote).getByRole("button", { name: t("buttons.close") }),
  );
  expect(document.querySelector(".fc-sticky-note canvas")).toBe(note);
  tools.unmount();
});
