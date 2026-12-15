import { t } from "@fcboard/fcboard/i18n";
import { getDefaultAppState } from "@fcboard/fcboard/appState";
import { Capacitor } from "@capacitor/core";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import { render as renderEditor } from "@fcboard/fcboard/tests/test-utils";

import { Fcboard } from "@fcboard/fcboard";

import type { FcboardElement } from "@fcboard/element/types";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";
import type { ResourceControlState } from "@fcboard/fcboard/interactiveResourceControls";

import { TeachingTools } from "./TeachingTools";
import { classroomCommands } from "./commands";
import { readWidgets } from "./widgets";
import { registerCanvasCommands } from "./canvasCommands";
import { closeToolWindow, toolWindows } from "./toolWindows";

const render = (children: React.ReactElement) =>
  renderEditor(
    <Fcboard UIOptions={{ unifiedToolbar: true }}>{children}</Fcboard>,
  );

afterEach(() => {
  act(() => toolWindows().forEach(({ id }) => closeToolWindow(id)));
  vi.restoreAllMocks();
});

const emptyApi = () =>
  ({
    getSceneElements: () => [],
    getAppState: () => ({
      ...getDefaultAppState(),
      selectedElementIds: {},
      scrollX: 0,
      scrollY: 0,
      width: 1600,
      height: 900,
      zoom: { value: 1 },
    }),
    onChange: () => () => {},
    setActiveTool: vi.fn(),
    updateScene: vi.fn(),
  } as unknown as FcboardImperativeAPI);

it("opens the built-in calculator without any installed OEM app and rejects unknown tools", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  let api!: FcboardImperativeAPI;
  const editor = (tools = false) => (
    <Fcboard
      UIOptions={{ unifiedToolbar: true }}
      onFcboardAPI={(value) => {
        api = value;
      }}
    >
      {tools && <TeachingTools api={api} />}
    </Fcboard>
  );
  const view = await renderEditor(editor());
  const stop = registerCanvasCommands(api);
  view.rerender(editor(true));
  try {
    await act(async () => {
      api.updateScene({ appState: { width: 1600, height: 900 } });
    });
    fireEvent.click(screen.getByRole("button", { name: t("fcboard.toolbox") }));
    fireEvent.click(
      screen.getByRole("button", {
        name: t("fcboard.open_name", { name: t("fcboard.calculator") }),
      }),
    );
    const calculatorPanel = await screen.findByRole("group", {
      name: t("fcboard.calculatorUi.title"),
    });
    const keypad = within(calculatorPanel);
    expect(calculatorPanel.querySelector("iframe")).toBeNull();
    expect(keypad.getByRole("status")).toHaveTextContent("0");
    expect(
      screen.queryByRole("dialog", { name: t("fcboard.toolbox") }),
    ).not.toBeInTheDocument();
    await expect(
      classroomCommands.execute({
        name: "tools.factory",
        args: { tool: "signal" },
      }),
    ).rejects.toThrow(t("fcboard.this_tool_is_not_installed_on_this_display"));
    const calculator = toolWindows()[0];
    const originalX = calculator.bounds.x;
    const originalWidth = calculator.bounds.width;
    expect(api.getSceneElements()).toHaveLength(0);
    expect(calculator.resource.id).toBe("builtin-calculator");
    expect(calculator.bounds.height).toBe(392);
    expect(calculator.bounds.width).toBe(280);
    expect(calculator.resource.html).toBe("");
    for (const name of ["1", "+", "1", "+"]) {
      fireEvent.click(keypad.getByRole("button", { name }));
    }
    expect(keypad.getByRole("status")).toHaveTextContent(/^1\+1\+$/);
    for (const name of ["1", "×", "2", "="]) {
      fireEvent.click(keypad.getByRole("button", { name }));
    }
    expect(keypad.getByRole("status")).toHaveTextContent(/^4$/);
    const inspection = (await classroomCommands.execute({
      name: "calculator.inspect",
    })) as ResourceControlState;
    expect(inspection.outputs).toEqual(["4"]);
    for (const label of ["+", "1", "="]) {
      await act(() =>
        classroomCommands.execute({
          name: "calculator.press",
          args: {
            version: inspection.version,
            control: inspection.controls.find((item) => item.label === label)!
              .id,
          },
        }),
      );
      expect(keypad.getByRole("status")).toHaveTextContent(
        label === "+" ? /^4\+$/ : label === "1" ? /^4\+1$/ : /^5$/,
      );
    }
    await act(() => classroomCommands.execute({ name: "tools.calculator" }));
    expect(toolWindows()).toHaveLength(1);
    const drag = keypad.getByRole("button", {
      name: t("fcboard.calculatorUi.title"),
    });
    fireEvent.keyDown(drag, { key: "ArrowRight" });
    expect(toolWindows()[0].bounds.x).toBeCloseTo(originalX + 16);
    expect(api.getSceneElements()).toHaveLength(0);
    const resize = screen.getByRole("button", { name: t("fcboard.size") });
    for (const [type, x, y] of [
      ["pointerdown", 100, 100],
      ["pointermove", 130, 120],
      ["pointerup", 130, 120],
    ] as const) {
      fireEvent(
        resize,
        Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
          pointerId: 8,
          pointerType: "touch",
          button: 0,
          clientX: x,
          clientY: y,
        }),
      );
    }
    expect(toolWindows()[0].bounds.width).toBeCloseTo(originalWidth + 30);
    expect(
      screen.getByRole("group", {
        name: t("fcboard.calculatorUi.title"),
      }),
    ).toBe(calculatorPanel);
    expect(keypad.getByRole("status")).toHaveTextContent(/^5$/);
    expect(api.getSceneElements()).toHaveLength(0);
    await act(() =>
      classroomCommands.execute({
        name: "tools.calculator",
        args: { open: false, id: calculator.id },
      }),
    );
    expect(api.getSceneElements()).toHaveLength(0);
    expect(toolWindows()).toHaveLength(0);
    expect(
      screen.queryByRole("group", { name: t("fcboard.calculatorUi.title") }),
    ).toBeNull();
  } finally {
    stop();
    view.unmount();
  }
});

it("restores the actual tool button after an opening failure", async () => {
  await render(<TeachingTools api={emptyApi()} />);
  const release = classroomCommands.register(
    "tools.curtain",
    "@internal",
    () => {
      throw new Error("幕布打开失败");
    },
  );
  try {
    await act(async () => {
      await classroomCommands.execute({ name: "tools.open" });
    });
    const button = screen.getByRole("button", {
      name: t("fcboard.open_name", { name: t("fcboard.curtain") }),
    });
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("幕布打开失败"),
    );
    expect(button).toBeEnabled();
  } finally {
    release();
  }
});

it.each(["ltr", "rtl"])(
  "exposes all tools together in %s without paging",
  async (direction) => {
    await render(<TeachingTools api={emptyApi()} />);
    await act(async () => {
      await classroomCommands.execute({ name: "tools.open" });
    });
    const panel = screen.getByRole("dialog", {
      name: t("fcboard.toolbox"),
    });
    panel.style.direction = direction;
    for (const label of [
      "recording",
      "ai_summary",
      "voice_commands",
      "visualizer.title",
    ] as const) {
      expect(
        screen.getByRole("button", { name: t(`fcboard.${label}`) }),
      ).toBeVisible();
    }
    expect(
      screen.queryByRole("button", { name: t("fcboard.next_page") }),
    ).toBeNull();
  },
);

it("keeps every built-in tool available without OEM packages and places curtain after timer", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  await render(<TeachingTools api={emptyApi()} />);
  await act(async () => {
    await classroomCommands.execute({ name: "tools.open" });
  });
  expect(classroomCommands.has("tools.factory")).toBe(true);
  for (const label of [
    "vote",
    "calculator",
    "spotlight",
    "timer",
    "curtain",
  ] as const) {
    expect(
      screen.getByRole("button", {
        name: t("fcboard.open_name", { name: t(`fcboard.${label}`) }),
      }),
    ).toBeEnabled();
  }
  const timer = screen.getByRole("button", {
    name: t("fcboard.open_name", { name: t("fcboard.timer") }),
  });
  const curtain = screen.getByRole("button", {
    name: t("fcboard.open_name", { name: t("fcboard.curtain") }),
  });
  expect(
    timer.compareDocumentPosition(curtain) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("replaces the toolbox transfer shortcut with one document camera entry", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  const invoke = vi.fn();
  const release = classroomCommands.register("ui.invoke", "@internal", invoke);
  const view = await render(<TeachingTools api={emptyApi()} />);
  await act(async () => {
    await classroomCommands.execute({ name: "tools.open" });
  });
  await waitFor(() =>
    expect(screen.queryByRole("status")).not.toBeInTheDocument(),
  );
  expect(
    screen.queryByRole("button", {
      name: t("fcboard.file_transfer"),
    }),
  ).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.visualizer.title") }),
  );
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith({
      command: "visualizer.open",
      origin: "tools",
    }),
  );
  expect(classroomCommands.has("tools.factory")).toBe(true);
  view.unmount();
  release();
});

it.each([
  ["ai_summary", "canvas.summary"],
  ["recording", "record.open"],
  ["visualizer.title", "visualizer.open"],
  ["quizForm.title", "assistant.open"],
] as const)(
  "runs %s from the toolbox through the existing UI command route",
  async (label, command) => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(false);
    const invoke = vi.fn();
    const release = classroomCommands.register(
      "ui.invoke",
      "@internal",
      invoke,
    );
    const view = await render(<TeachingTools api={emptyApi()} />);
    try {
      await act(async () => {
        await classroomCommands.execute({ name: "tools.open" });
      });
      if (label === "quizForm.title") {
        expect(
          screen.getAllByRole("button", { name: t("fcboard.quizForm.title") }),
        ).toHaveLength(1);
        expect(
          screen.queryByRole("button", { name: t("fcboard.capture") }),
        ).toBeNull();
      }
      fireEvent.click(
        screen.getByRole("button", { name: t(`fcboard.${label}`) }),
      );
      await waitFor(() =>
        expect(invoke).toHaveBeenCalledWith({ command, origin: "tools" }),
      );
      expect(
        screen.queryByRole("dialog", { name: t("fcboard.toolbox") }),
      ).not.toBeInTheDocument();
    } finally {
      view.unmount();
      release();
    }
  },
);

it("toggles the toolbox on each repeated tap and exposes requested real tools", async () => {
  await render(<TeachingTools api={emptyApi()} />);
  let time = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => time);
  const trigger = screen.getByRole("button", { name: t("fcboard.toolbox") });
  fireEvent.click(trigger);
  expect(
    screen.getByRole("button", {
      name: t("fcboard.geometry_tools"),
    }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: t("fcboard.ai_summary") }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: t("fcboard.voice_commands") }),
  ).toBeVisible();
  time += 400;
  fireEvent.click(trigger);
  expect(
    screen.queryByRole("dialog", { name: t("fcboard.toolbox") }),
  ).toBeNull();
  time += 400;
  fireEvent.click(trigger);
  expect(
    screen.getByRole("dialog", { name: t("fcboard.toolbox") }),
  ).toBeVisible();
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  fireEvent.click(document.body);
  expect(
    screen.queryByRole("dialog", { name: t("fcboard.toolbox") }),
  ).toBeNull();
});

it("closes the tool picker with the toolbar and allows the AI to show it again", async () => {
  const api = emptyApi();
  const state = { ...api.getAppState(), toolbarHidden: false };
  vi.spyOn(api, "getAppState").mockImplementation(() => state);
  let change: () => void = () => {};
  vi.spyOn(api, "onChange").mockImplementation((callback) => {
    change = () => callback([], state, {});
    return () => {};
  });
  await render(<TeachingTools api={api} />);
  await act(async () => {
    await classroomCommands.execute({ name: "tools.open" });
  });
  expect(
    screen.getByRole("dialog", { name: t("fcboard.toolbox") }),
  ).toBeInTheDocument();
  act(() => {
    state.toolbarHidden = true;
    change();
  });
  expect(
    screen.queryByRole("dialog", { name: t("fcboard.toolbox") }),
  ).not.toBeInTheDocument();
  await act(async () => {
    await classroomCommands.execute({ name: "tools.open" });
  });
  expect(api.updateScene).toHaveBeenCalledWith({
    appState: { toolbarHidden: false },
  });
  expect(
    screen.getByRole("dialog", { name: t("fcboard.toolbox") }),
  ).toBeInTheDocument();
  await act(async () => {
    await classroomCommands.execute({ name: "tools.close" });
  });
  expect(
    screen.queryByRole("dialog", { name: t("fcboard.toolbox") }),
  ).toBeNull();
});

it("starts the independent timer without creating a teaching object and rejects its obsolete insertion path", async () => {
  let scene: readonly FcboardElement[] = [];
  const api = {
    getSceneElements: () => scene,
    getAppState: () => ({
      ...getDefaultAppState(),
      selectedElementIds: {},
      scrollX: 0,
      scrollY: 0,
      width: 1600,
      height: 900,
      zoom: { value: 1 },
    }),
    onChange: () => () => {},
    setActiveTool: vi.fn(),
    updateScene: (value: { elements?: readonly FcboardElement[] }) => {
      if (value.elements) {
        scene = value.elements;
      }
    },
  } as unknown as FcboardImperativeAPI;
  await render(<TeachingTools api={api} />);
  await act(async () => {
    await classroomCommands.execute({
      name: "tools.timer",
      args: { action: "start", seconds: 300 },
    });
  });
  expect(toolWindows()[0].resource.timer).toMatchObject({ duration: 300000 });
  expect(toolWindows()[0].resource.timer?.started).toEqual(expect.any(Number));
  expect(readWidgets(api)).toEqual([]);
  expect(scene).toEqual([]);
  await expect(
    classroomCommands.execute({
      name: "tools.insert",
      args: { kind: "timer" },
    }),
  ).rejects.toThrow(t("fcboard.this_teaching_tool_is_unavailable"));
});
