import { Capacitor } from "@capacitor/core";

import {
  registerAppScreenCommands,
  screenInspect,
  screenTouch,
} from "./appScreen";
import {
  classroomCommands,
  executeBoardCommand,
  directCommand,
} from "./commands";
import { Classroom } from "./native";

vi.mock("./native", () => ({
  Classroom: {
    openVoiceIntent: vi.fn(),
    inspectSystemWindow: vi.fn(),
    clickSystemWindow: vi.fn(),
    editSystemWindow: vi.fn(),
    scrollSystemWindow: vi.fn(),
    searchLaunchableApps: vi.fn(),
    inspectAppScreen: vi.fn(),
    inspectExternalScreen: vi.fn(),
    touchExternalScreen: vi.fn(),
    cancelExternalTouch: vi.fn(),
    touchAppScreen: vi.fn(),
    cancelAppTouch: vi.fn(),
  },
}));

const frame = {
  image: "data:image/jpeg;base64,YQ==",
  frameId: "active-window",
  width: 800,
  height: 600,
  window: "dialog" as const,
};
const look = { name: screenInspect };
const touch = {
  name: screenTouch,
  args: {
    frameId: frame.frameId,
    paths: [
      [
        [200, 500],
        [350, 500],
      ],
      [
        [800, 500],
        [650, 500],
      ],
    ],
  },
};

afterEach(() => vi.restoreAllMocks());

it("forwards discovered Android controls to semantic actions and preserves partial results", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  const window = {
    packageName: "demo.reader",
    windowId: 17,
    labels: ["Search"],
    inputs: [{ selector: "demo.reader:id/search", acceptsSubmit: false }],
    scrollAreas: [
      { selector: "demo.reader:id/results", directions: ["forward"] as const },
    ].map(({ selector, directions }) => ({
      selector,
      directions: [...directions],
    })),
    truncated: false,
  };
  vi.mocked(Classroom.inspectSystemWindow).mockResolvedValue(window);
  const click = vi
    .mocked(Classroom.clickSystemWindow)
    .mockResolvedValue({ clicked: true });
  const edit = vi.mocked(Classroom.editSystemWindow).mockResolvedValue({
    changed: true,
    submitted: false,
  });
  const scroll = vi
    .mocked(Classroom.scrollSystemWindow)
    .mockResolvedValue({ dispatched: true });
  const stop = registerAppScreenCommands();
  try {
    await expect(
      executeBoardCommand({ name: "system.window.inspect" }),
    ).resolves.toEqual(window);
    const button = { windowId: window.windowId, label: window.labels[0] };
    await expect(
      executeBoardCommand({ name: "system.window.click", args: button }),
    ).resolves.toEqual({ clicked: true });
    expect(click).toHaveBeenCalledWith(button);
    const field = {
      windowId: window.windowId,
      selector: window.inputs[0].selector,
      text: "牛顿第二定律",
      submit: true,
    };
    await expect(
      executeBoardCommand({ name: "system.window.edit", args: field }),
    ).resolves.toEqual({ changed: true, submitted: false });
    expect(edit).toHaveBeenCalledWith(field);
    const area = window.scrollAreas[0];
    const move = {
      windowId: window.windowId,
      direction: area.directions[0],
      selector: area.selector,
    };
    await expect(
      executeBoardCommand({ name: "system.window.scroll", args: move }),
    ).resolves.toEqual({ dispatched: true });
    expect(scroll).toHaveBeenCalledWith(move);
    expect(Classroom.inspectExternalScreen).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("requires a current frame and preserves its two coordinated touch paths", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  vi.mocked(Classroom.inspectAppScreen).mockResolvedValue(frame);
  const nativeTouch = vi.mocked(Classroom.touchAppScreen).mockResolvedValue({
    frameId: frame.frameId,
    dispatched: 6,
    status: "delivered",
  });
  const stop = registerAppScreenCommands();
  try {
    await expect(executeBoardCommand(touch)).rejects.toThrow(
      "Inspect it again",
    );
    await expect(executeBoardCommand(look)).resolves.toEqual(frame);
    classroomCommands.touch();
    await expect(executeBoardCommand(touch)).rejects.toThrow(
      "Inspect it again",
    );
    await executeBoardCommand(look);
    await expect(executeBoardCommand(touch)).resolves.toMatchObject({
      dispatched: 6,
      status: "delivered",
    });
    await expect(executeBoardCommand(touch)).rejects.toThrow(
      "Inspect it again",
    );
    expect(nativeTouch).toHaveBeenCalledTimes(1);
    expect(nativeTouch).toHaveBeenCalledWith({
      ...touch.args,
      id: expect.any(String),
      durationMs: undefined,
      taps: undefined,
    });
  } finally {
    stop();
  }
});

it("cancels only the native gesture owned by the interrupted task", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  vi.mocked(Classroom.inspectAppScreen).mockResolvedValue(frame);
  const abort = new AbortController();
  const nativeTouch = vi
    .spyOn(Classroom, "touchAppScreen")
    .mockImplementation(async () => {
      abort.abort();
      throw new Error("Touch cancelled");
    });
  const cancel = vi
    .spyOn(Classroom, "cancelAppTouch")
    .mockResolvedValue(undefined);
  const stop = registerAppScreenCommands();
  try {
    await executeBoardCommand(look);
    await expect(
      executeBoardCommand(touch, abort.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith({
      id: nativeTouch.mock.calls[0][0].id,
    });
  } finally {
    stop();
  }
});

it.each([false, true])(
  "uses a scoped external gesture once (swipe=%s)",
  async (swipe) => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    const external = {
      ...frame,
      frameId: "outside",
      window: "external" as const,
      packageName: "demo.reader",
    };
    const inspect = vi
      .mocked(Classroom.inspectExternalScreen)
      .mockResolvedValue(external);
    const nativeTouch = vi
      .mocked(Classroom.touchExternalScreen)
      .mockResolvedValue({
        frameId: external.frameId,
        dispatched: 1,
        status: "delivered",
      });
    const stop = registerAppScreenCommands();
    try {
      const lookOutside = { ...look, args: { scope: "external" } };
      const press = {
        name: screenTouch,
        args: {
          frameId: external.frameId,
          paths: [
            swipe
              ? [
                  [230, 190],
                  [230, 630],
                ]
              : [[230, 190]],
          ],
        },
      };
      await expect(executeBoardCommand(lookOutside)).resolves.toEqual(external);
      await expect(
        executeBoardCommand({
          ...press,
          args: { ...press.args, taps: swipe ? 2 : 3 },
        }),
      ).rejects.toThrow("one tap");
      await expect(
        executeBoardCommand(
          swipe ? press : { ...press, args: { ...press.args, taps: 2 } },
        ),
      ).resolves.toMatchObject({
        status: "delivered",
        scope: "external",
      });
      await expect(executeBoardCommand(press)).rejects.toThrow(
        "Inspect it again",
      );
      expect(inspect).toHaveBeenCalledTimes(1);
      expect(nativeTouch).toHaveBeenCalledTimes(1);
      expect(nativeTouch).toHaveBeenCalledWith({
        id: expect.any(String),
        frameId: external.frameId,
        startX: 230,
        startY: 190,
        ...(swipe ? { endX: 230, endY: 630 } : { taps: 2 }),
      });
    } finally {
      stop();
    }
  },
);

it("dispatches exact system shortcuts without mistaking a board timer or multi-step request for an alarm", async () => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  const stop = registerAppScreenCommands();
  try {
    const open = vi
      .mocked(Classroom.openVoiceIntent)
      .mockResolvedValue({ status: "dispatched" });
    const alarm = directCommand("帮我设置一个下午三点半的闹钟");
    await expect(executeBoardCommand(alarm!)).resolves.toMatchObject({
      status: "dispatched",
    });
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "alarm", hour: 15, minute: 30 }),
    );
    expect(directCommand("设个25:90的闹钟")).toBeNull();
    expect(directCommand("设个7点的闹钟然后打开微信")).toBeNull();
    expect(directCommand("开始系统计时器三分钟")).toMatchObject({
      name: "system.intent",
      args: { kind: "timer", seconds: 180 },
    });
    expect(directCommand("开始计时三分钟")?.name).toBe("tools.timer");
    expect(directCommand("记一条待办：备课")).toMatchObject({
      name: "system.intent",
      args: { kind: "note", message: "备课" },
    });
  } finally {
    stop();
  }
});
