import { Capacitor } from "@capacitor/core";

import {
  registerAppScreenCommands,
  screenInspect,
  screenTouch,
} from "./appScreen";
import { classroomCommands, executeBoardCommand } from "./commands";
import { Classroom } from "./native";

vi.mock("./native", () => ({
  Classroom: {
    inspectAppScreen: vi.fn(),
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
