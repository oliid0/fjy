import { startRealtimeSpeech } from "./realtimeSpeech";
import { defaults, saveSettings } from "./settings";
import * as cloud from "./cloudSpeech";
import * as local from "./localSpeech";
import { createRecordingSpeakerMatcher } from "./recordingSpeakers";

const platform = vi.hoisted(() => ({ native: true }));
vi.mock("@capacitor/core", async (original) => ({
  ...(await original<typeof import("@capacitor/core")>()),
  Capacitor: { isNativePlatform: () => platform.native },
}));

const capture = () => ({
  stop: vi.fn().mockResolvedValue(undefined),
  cancel: vi.fn().mockResolvedValue(undefined),
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  saveSettings(
    {
      ...defaults,
      speech: "local",
      transcription: "cloud",
      speechKey: "speech-key",
    },
    false,
  );
  platform.native = true;
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("prefers cloud, drains final words on stop and ignores late callbacks", async () => {
  const cloudHandle = capture();
  const start = vi
    .spyOn(cloud, "startCloudSpeech")
    .mockResolvedValue(cloudHandle);
  const offline = vi.spyOn(local, "startLocalSpeech");
  const lines = vi.fn();
  const handle = await startRealtimeSpeech(lines, vi.fn());
  cloudHandle.stop.mockImplementation(async () => {
    start.mock.calls[0][0]({ time: 2, text: "final words" });
  });
  await handle.stop();
  expect(lines).toHaveBeenCalledWith(
    expect.objectContaining({ text: "final words" }),
  );
  start.mock.calls[0][0]({ time: 3, text: "late" });
  expect(lines).toHaveBeenCalledTimes(1);
  expect(offline).not.toHaveBeenCalled();
});

it("reports a failed cloud transcription without starting the local model", async () => {
  const start = vi
    .spyOn(cloud, "startCloudSpeech")
    .mockRejectedValue(new Error("Unauthorized"));
  const offline = vi.spyOn(local, "startLocalSpeech");
  await expect(startRealtimeSpeech(vi.fn(), vi.fn())).rejects.toThrow(
    "Unauthorized",
  );
  expect(start).toHaveBeenCalledTimes(1);
  expect(offline).not.toHaveBeenCalled();
});

it("uses the local speaker matcher only when transcription is set to local", async () => {
  saveSettings({ ...defaults, speech: "cloud", transcription: "local" }, false);
  const start = vi.spyOn(cloud, "startCloudSpeech");
  const offline = vi
    .spyOn(local, "startLocalSpeech")
    .mockResolvedValue(capture());
  const identify = createRecordingSpeakerMatcher();
  const handle = await startRealtimeSpeech(
    vi.fn(),
    vi.fn(),
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    identify,
  );
  expect(start).not.toHaveBeenCalled();
  expect(offline.mock.calls[0][5]).toBe(identify);
  await handle.stop();
});

it("reconnects cloud transcription on the same stream and keeps the recording clock", async () => {
  let now = 10000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const first = capture();
  const next = capture();
  const start = vi
    .spyOn(cloud, "startCloudSpeech")
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(next);
  const offline = vi.spyOn(local, "startLocalSpeech");
  const lines = vi.fn();
  const stream = {} as MediaStream;
  const handle = await startRealtimeSpeech(lines, vi.fn(), stream);
  start.mock.calls[0][0]({ time: 2, text: "before reconnect" });
  now += 5000;
  start.mock.calls[0][1]("WebSocket connection closed");
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
  expect(first.cancel).toHaveBeenCalledTimes(1);
  expect(start.mock.calls[1][2]).toBe(stream);
  expect(offline).not.toHaveBeenCalled();
  start.mock.calls[0][0]({ time: 9, text: "stale cloud" });
  start.mock.calls[1][0]({ time: 1, text: "after reconnect" });
  expect(lines.mock.calls.map(([line]) => line)).toEqual([
    { time: 2, text: "before reconnect" },
    { time: 6, text: "after reconnect" },
  ]);
  await handle.stop();
  expect(next.stop).toHaveBeenCalledTimes(1);
});

it("does not reopen a microphone when cancelled during a delayed cloud failure cleanup", async () => {
  const cloudHandle = capture();
  let release!: () => void;
  cloudHandle.cancel.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const start = vi
    .spyOn(cloud, "startCloudSpeech")
    .mockResolvedValue(cloudHandle);
  const offline = vi.spyOn(local, "startLocalSpeech");
  const lines = vi.fn();
  const handle = await startRealtimeSpeech(lines, vi.fn());
  start.mock.calls[0][1]("offline");
  await vi.waitFor(() => expect(cloudHandle.cancel).toHaveBeenCalledTimes(1));
  const ending = handle.cancel();
  release();
  await ending;
  expect(offline).not.toHaveBeenCalled();
  start.mock.calls[0][0]({ time: 3, text: "cancelled" });
  expect(lines).not.toHaveBeenCalled();
});

it("requires a key for cloud transcription even when real-time voice is local", async () => {
  saveSettings({ ...defaults, speech: "local", transcription: "cloud" }, false);
  const offline = vi.spyOn(local, "startLocalSpeech");
  const start = vi.spyOn(cloud, "startCloudSpeech");
  await expect(startRealtimeSpeech(vi.fn(), vi.fn())).rejects.toThrow();
  expect(start).not.toHaveBeenCalled();
  expect(offline).not.toHaveBeenCalled();
});

it("keeps reopening healthy but idle cloud sessions instead of exhausting a lifetime retry counter", async () => {
  vi.useFakeTimers();
  const start = vi
    .spyOn(cloud, "startCloudSpeech")
    .mockImplementation(async () => capture());
  const offline = vi.spyOn(local, "startLocalSpeech");
  const handle = await startRealtimeSpeech(vi.fn(), vi.fn());
  try {
    for (let index = 0; index < 5; index++) {
      await vi.advanceTimersByTimeAsync(12000);
      start.mock.calls.at(-1)![1]("WebSocket connection closed");
      await vi.advanceTimersByTimeAsync(0);
      expect(start).toHaveBeenCalledTimes(index + 2);
    }
    expect(offline).not.toHaveBeenCalled();
  } finally {
    await handle.cancel();
    vi.useRealTimers();
  }
});
