import { Capacitor } from "@capacitor/core";
import { blobToArrayBuffer } from "@fcboard/fcboard/data/blob";

import {
  autoSaveRecording,
  prepareRecordingPackage,
  prepareRecordingPlayback,
  recordingFiles,
  saveRecordingFiles,
  saveRecordingMedia,
} from "./recordingExport";
import { defaults, saveSettings } from "./settings";
import { transcribe } from "./speech";

import type { Recording } from "./recording";

const engine = vi.hoisted(() => ({
  begin: vi.fn(),
  append: vi.fn(),
  complete: vi.fn(),
  save: vi.fn(),
  saveDownloads: vi.fn(),
  share: vi.fn(),
  close: vi.fn(),
  transcribeStored: vi.fn(),
  openRecording: vi.fn(),
  readRecording: vi.fn(),
  closeRecording: vi.fn(),
}));
vi.mock("@capacitor/core", async (original) => ({
  ...(await original<typeof import("@capacitor/core")>()),
  registerPlugin: () => engine,
}));
const recording: Recording = {
  id: "test",
  created: 0,
  duration: 10,
  mode: "screen",
  blob: new Blob([new Uint8Array(300000).fill(7)], { type: "video/webm" }),
  transcript: [{ time: 2, text: "F=ma" }],
  summary: "Acceleration equals force divided by mass.",
};
beforeEach(() => {
  vi.clearAllMocks();
  engine.begin.mockResolvedValue({ id: "export" });
  engine.append.mockResolvedValue(undefined);
  engine.complete.mockResolvedValue(undefined);
  engine.close.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  delete (window as Window & { showDirectoryPicker?: unknown })
    .showDirectoryPicker;
  delete (window as Window & { showSaveFilePicker?: unknown })
    .showSaveFilePicker;
});

const stored = { storedId: "primary", size: 400000000, type: "video/mp4" };

it.each([false, true])(
  "stages both stored tracks without uploading them (playback: %s)",
  async (playback) => {
    const cameraBlob = { ...stored, storedId: "camera" };
    const item = await (playback
      ? prepareRecordingPlayback
      : prepareRecordingPackage)(
      { ...recording, blob: stored, cameraBlob },
      new AbortController().signal,
    );
    expect(engine.begin).toHaveBeenCalledWith(
      expect.objectContaining({
        storedId: "primary",
        size: stored.size,
        mime: stored.type,
        camera: { storedId: "camera", size: stored.size, mime: stored.type },
      }),
    );
    expect(engine.append).not.toHaveBeenCalled();
    expect(engine.complete).toHaveBeenCalledWith(
      playback ? { id: "export", playback: true } : { id: "export" },
    );
    await item.close();
  },
);

it("uses the file-backed speech request for an Android stored recording", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  saveSettings(
    {
      ...defaults,
      speech: "custom",
      speechEndpoint: "https://example.com/transcriptions",
      speechModel: "speech-test",
    },
    false,
  );
  engine.transcribeStored.mockResolvedValue({
    status: 200,
    data: '{"segments":[{"start":2,"text":"voice"}]}',
  });
  await expect(transcribe(stored)).resolves.toEqual([
    { time: 2, text: "voice" },
  ]);
  expect(engine.transcribeStored).toHaveBeenCalledWith(
    expect.objectContaining({
      storedId: "primary",
      size: stored.size,
      model: "speech-test",
    }),
  );
  expect(fetcher).not.toHaveBeenCalled();
});

it("streams private recording transcript batches without downloading or buffering the media in the WebView", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  saveSettings({ ...defaults, speech: "local" }, false);
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  vi.stubGlobal("AudioContext", undefined);
  const first = Array.from({ length: 192 }, (_, index) => Number(index === 0));
  const second = Array.from({ length: 192 }, (_, index) => Number(index === 1));
  engine.openRecording.mockResolvedValue(undefined);
  engine.readRecording
    .mockResolvedValueOnce({
      lines: [{ time: 2, text: "甲", speakerEmbedding: first }],
      done: false,
    })
    .mockResolvedValueOnce({ lines: [], done: false })
    .mockResolvedValueOnce({
      lines: [
        { time: 8, text: "乙", speakerEmbedding: second },
        { time: 9, text: "甲继续", speakerEmbedding: first },
      ],
      done: true,
    });
  engine.closeRecording.mockResolvedValue(undefined);
  await expect(transcribe(stored)).resolves.toEqual([
    { time: 2, text: "甲", speaker: "A" },
    { time: 8, text: "乙", speaker: "B" },
    { time: 9, text: "甲继续", speaker: "A" },
  ]);
  const { id } = engine.openRecording.mock.calls[0][0];
  expect(engine.openRecording).toHaveBeenCalledWith({
    id,
    storedId: stored.storedId,
    mime: stored.type,
    size: stored.size,
  });
  expect(engine.readRecording.mock.calls).toEqual([
    [{ id }],
    [{ id }],
    [{ id }],
  ]);
  expect(engine.closeRecording).toHaveBeenCalledWith({ id });
  expect(engine.begin).not.toHaveBeenCalled();
  expect(fetcher).not.toHaveBeenCalled();
});

it("stages an older Blob in bounded chunks and releases the reader and staging entry on failure", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  saveSettings({ ...defaults, speech: "local" }, false);
  engine.openRecording.mockResolvedValue(undefined);
  engine.readRecording.mockRejectedValueOnce(
    new Error("Unavailable audio decoder"),
  );
  engine.closeRecording.mockResolvedValue(undefined);
  await expect(transcribe(recording.blob)).rejects.toThrow(
    "Unavailable audio decoder",
  );
  const { id } = engine.openRecording.mock.calls[0][0];
  expect(engine.openRecording).toHaveBeenCalledWith({
    id,
    playbackId: "export",
  });
  expect(engine.append.mock.calls.map(([options]) => options.offset)).toEqual([
    0, 262144,
  ]);
  expect(engine.complete).toHaveBeenCalledWith({
    id: "export",
    playback: true,
  });
  expect(engine.closeRecording).toHaveBeenCalledWith({ id });
  expect(engine.close).toHaveBeenCalledWith({ id: "export" });
  expect(engine.closeRecording.mock.invocationCallOrder[0]).toBeLessThan(
    engine.close.mock.invocationCallOrder[0],
  );
});

it("opens a real media destination picker and writes exactly the recording bytes", async () => {
  const output = {
    write: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn(),
  };
  const picker = vi
    .fn()
    .mockResolvedValue({ createWritable: async () => output });
  Object.assign(window, { showSaveFilePicker: picker });
  await saveRecordingMedia(recording);
  expect(picker).toHaveBeenCalledWith({ suggestedName: "Fcboard-test.webm" });
  expect(
    new Uint8Array(await blobToArrayBuffer(output.write.mock.calls[0][0])),
  ).toEqual(new Uint8Array(300000).fill(7));
  expect(output.close).toHaveBeenCalledTimes(1);
});

it("routes media saving through the same native package with an explicit media flag", async () => {
  const item = await prepareRecordingPackage(
    recording,
    new AbortController().signal,
  );
  await item.save(true);
  expect(engine.save).toHaveBeenCalledWith({ id: "export", media: true });
  await item.close();
});

it("exports the actual media plus timestamped text and summary", async () => {
  const files = recordingFiles(recording);
  expect(files.map((file) => file.name)).toEqual([
    "Fcboard-test.webm",
    "Fcboard-test-transcript.txt",
    "Fcboard-test-summary.md",
  ]);
  expect(new Uint8Array(await blobToArrayBuffer(files[0]))).toEqual(
    new Uint8Array(300000).fill(7),
  );
  expect(new TextDecoder().decode(await blobToArrayBuffer(files[1]))).toBe(
    "[00:02] F=ma",
  );
  expect(new TextDecoder().decode(await blobToArrayBuffer(files[2]))).toBe(
    recording.summary,
  );
});
it("uploads bounded chunks in order before allowing native save or share", async () => {
  const item = await prepareRecordingPackage(
    recording,
    new AbortController().signal,
  );
  expect(engine.append.mock.calls.map(([chunk]) => chunk.offset)).toEqual([
    0, 262144,
  ]);
  expect(
    engine.append.mock.calls.every(([chunk]) => chunk.data.length <= 350000),
  ).toBe(true);
  expect(engine.complete).toHaveBeenCalledWith({ id: "export" });
  await item.save();
  await item.share();
  await item.close();
  expect(engine.save).toHaveBeenCalledWith({ id: "export" });
  expect(engine.share).toHaveBeenCalledWith({ id: "export" });
});
it("discards a cancelled partial native export instead of completing it", async () => {
  const controller = new AbortController();
  engine.append.mockImplementation(async () => controller.abort());
  await expect(
    prepareRecordingPackage(recording, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(engine.append).toHaveBeenCalledTimes(1);
  expect(engine.complete).not.toHaveBeenCalled();
  expect(engine.close).toHaveBeenCalledWith({ id: "export" });
});
it("writes all three files after one directory choice", async () => {
  const output = {
    write: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn(),
  };
  const directory = {
    getFileHandle: vi
      .fn()
      .mockResolvedValue({ createWritable: vi.fn().mockResolvedValue(output) }),
  };
  const picker = vi.fn().mockResolvedValue(directory);
  Object.assign(window, { showDirectoryPicker: picker });
  await saveRecordingFiles(recording);
  expect(picker).toHaveBeenCalledTimes(1);
  expect(directory.getFileHandle).toHaveBeenCalledTimes(3);
  expect(output.write.mock.calls.map(([file]) => file.name)).toEqual(
    recordingFiles(recording).map((file) => file.name),
  );
  expect(output.close).toHaveBeenCalledTimes(3);
});

it("finishes a native media archive before saving a real download, and closes it on failure", async () => {
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  engine.saveDownloads.mockResolvedValueOnce({
    saved: true,
    uri: "content://downloads/recording",
  });
  expect(await autoSaveRecording(recording)).toEqual({
    saved: true,
    uri: "content://downloads/recording",
  });
  expect(engine.complete.mock.invocationCallOrder[0]).toBeLessThan(
    engine.saveDownloads.mock.invocationCallOrder[0],
  );
  expect(engine.close).toHaveBeenCalledWith({ id: "export" });
  engine.saveDownloads.mockRejectedValueOnce(new Error("Storage full"));
  await expect(autoSaveRecording(recording)).rejects.toThrow("Storage full");
  expect(engine.close).toHaveBeenCalledTimes(2);
});
