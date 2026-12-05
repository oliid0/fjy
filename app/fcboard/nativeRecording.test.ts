import { Capacitor } from "@capacitor/core";

import { BoardRecorder } from "./recording";

const engine = vi.hoisted(() => ({
  addListener: vi.fn(),
  start: vi.fn(),
  control: vi.fn(),
  acknowledge: vi.fn(),
}));

vi.mock("@capacitor/core", async (original) => {
  const actual = await original<typeof import("@capacitor/core")>();
  return {
    ...actual,
    registerPlugin: (name: string) =>
      name === "FcboardRecordingCapture" ? engine : actual.registerPlugin(name),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each(["audio", "screen", "camera", "combined"] as const)(
  "records Android mode %s using native capture, its single microphone, and file references",
  async (mode) => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    const removals = vi.fn(async () => {});
    let audio!: (event: { id: string; pcm: string }) => void;
    let complete!: (event: {
      id: string;
      blob: { storedId: string; type: string; size: number };
      duration: number;
    }) => void;
    engine.addListener.mockImplementation(
      async (name: string, listener: typeof audio | typeof complete) => {
        if (name === "recordingAudio") {
          audio = listener as typeof audio;
        } else {
          complete = listener as typeof complete;
        }
        return { remove: removals };
      },
    );
    const start = engine.start.mockResolvedValue(undefined);
    const control = engine.control.mockResolvedValue(undefined);
    const ack = engine.acknowledge.mockResolvedValue(undefined);
    const recorder = new BoardRecorder();
    await recorder.start(mode, vi.fn());
    const id = start.mock.calls[0][0].id;
    expect(start).toHaveBeenCalledWith({ id, mode });
    audio({ id, pcm: "AAAA" });
    const receive = vi.fn();
    recorder.native!.listenPCM(receive);
    expect(receive).toHaveBeenCalledWith("AAAA", 16000);
    expect(ack).toHaveBeenCalledWith({ id });
    await recorder.pause();
    await recorder.resume();
    const stopped = recorder.stop();
    expect(control.mock.calls.map(([args]) => args.action)).toEqual([
      "pause",
      "resume",
      "stop",
    ]);
    const blob = {
      storedId: "file",
      size: 2000000,
      type: mode === "audio" ? "audio/mp4" : "video/mp4",
    };
    complete({ id, duration: 2, blob });
    expect(await stopped).toMatchObject({ blob, duration: 2 });
    expect(removals).toHaveBeenCalledTimes(2);
  },
);
