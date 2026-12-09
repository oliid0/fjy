import { t, setLanguage, languages } from "@fcboard/fcboard/i18n";

import { startSystemSpeech, transcribe } from "./speech";
import { currentSettings, defaults, saveSettings } from "./settings";

const offline = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("./localSpeech", () => ({ startLocalSpeech: offline.start }));

const native = vi.hoisted(() => ({
  available: vi.fn(),
  requestPermissions: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => false },
  registerPlugin: () => native,
}));

describe("Android system speech", () => {
  afterEach(() => vi.useRealTimers());
  beforeEach(async () => {
    vi.clearAllMocks();
    saveSettings({ ...defaults, speechLanguage: "zh-CN" }, false);
    await setLanguage(languages.find((lang) => lang.code === "zh-CN")!);
    native.start.mockReset();
    native.start.mockResolvedValue({ matches: [] });
    native.available.mockResolvedValue({ available: true });
    native.requestPermissions.mockResolvedValue({
      speechRecognition: "granted",
    });
    native.stop.mockResolvedValue(undefined);
    offline.stop.mockResolvedValue(undefined);
    offline.cancel.mockResolvedValue(undefined);
    offline.start.mockResolvedValue({
      stop: offline.stop,
      cancel: offline.cancel,
    });
  });
  it("requires an installed system provider without loading the offline model", async () => {
    native.available.mockResolvedValue({ available: false });
    await expect(startSystemSpeech(vi.fn(), vi.fn())).rejects.toThrow(
      t("fcboard.install_system_speech"),
    );
    expect(native.start).not.toHaveBeenCalled();
    expect(native.requestPermissions).not.toHaveBeenCalled();
    expect(offline.start).not.toHaveBeenCalled();
  });
  it("keeps explicit offline recognition even with a saved cloud speech key", () => {
    saveSettings(
      { ...defaults, speech: "local", speechKey: "speech-key" },
      false,
    );
    expect(currentSettings().speech).toBe("local");
  });
  it("requires microphone permission before invoking an Android provider", async () => {
    native.available.mockResolvedValue({ available: true });
    native.requestPermissions.mockResolvedValue({
      speechRecognition: "denied",
    });
    await expect(startSystemSpeech(vi.fn(), vi.fn())).rejects.toThrow(
      t("fcboard.allow_microphone_and_speech_recognition_access"),
    );
  });
  it("passes only final recognition results to the command handler", async () => {
    native.start.mockResolvedValue({ matches: ["帮我画个立方体"] });
    const result = vi.fn();
    const stop = await startSystemSpeech(result, vi.fn());
    await Promise.resolve();
    expect(result).toHaveBeenCalledWith("帮我画个立方体");
    expect(native.start).toHaveBeenCalledTimes(1);
    stop();
  });
  it("ignores a late result after the user stops listening", async () => {
    let finish!: (value: { matches: string[] }) => void;
    native.start.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const result = vi.fn();
    const stop = await startSystemSpeech(result, vi.fn());
    stop();
    finish({ matches: ["不应执行的指令"] });
    await Promise.resolve();
    expect(result).not.toHaveBeenCalled();
    expect(native.stop).toHaveBeenCalled();
  });
  it("reports a broken system provider without switching to offline recognition", async () => {
    native.start.mockRejectedValue({
      code: "speech-11",
      message: "Service unavailable",
    });
    const error = vi.fn();
    const stop = await startSystemSpeech(vi.fn(), error);
    for (let i = 0; i < 4; i++) {
      await Promise.resolve();
    }
    expect(offline.start).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      t("fcboard.speech_recognition_failed_error", {
        error: "Service unavailable",
      }),
    );
    stop();
  });
  it("restarts after a quiet continuous interval without opening another microphone", async () => {
    vi.useFakeTimers();
    native.start
      .mockRejectedValueOnce({ code: "speech-6" })
      .mockResolvedValue({ matches: [] });
    const stop = await startSystemSpeech(vi.fn(), vi.fn(), true);
    await vi.advanceTimersByTimeAsync(300);
    expect(native.start).toHaveBeenCalledTimes(2);
    expect(offline.start).not.toHaveBeenCalled();
    stop();
    await vi.advanceTimersByTimeAsync(500);
    expect(native.start).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
  it("does not reopen the offline microphone after Android interrupts a session", async () => {
    native.start.mockRejectedValue({ code: "cancelled" });
    const error = vi.fn();
    const stop = await startSystemSpeech(vi.fn(), error);
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
    }
    expect(offline.start).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      t("fcboard.speech_recognition_ended_start_listening_again"),
    );
    stop();
  });
  it("requests automatic language recognition despite an obsolete saved override", async () => {
    saveSettings({ ...defaults, speechLanguage: "en-US" }, false);
    const stop = await startSystemSpeech(vi.fn(), vi.fn());
    expect(native.start).toHaveBeenCalledTimes(1);
    stop();
  });
});

it.each(["auto", "ja-JP"])(
  "lets the transcription service detect mixed speech despite obsolete language %s",
  async (speechLanguage) => {
    saveSettings(
      {
        ...defaults,
        transcription: "custom",
        speechEndpoint: "https://voice.example.test/transcribe",
        speechLanguage,
      },
      false,
    );
    const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ text: "spoken original" }),
    } as Response);
    try {
      await transcribe(new Blob(["audio"], { type: "audio/webm" }));
      const form = fetcher.mock.calls[0][1]!.body as FormData;
      expect(form.has("language")).toBe(false);
    } finally {
      fetcher.mockRestore();
    }
  },
);

it("keeps audio upload away from a configured custom text-to-speech endpoint", async () => {
  saveSettings(
    {
      ...defaults,
      transcription: "custom",
      speechEndpoint: "https://speech.test/v1/audio/speech",
      speechModel: "tts-1",
    },
    false,
  );
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  try {
    await expect(
      transcribe(new Blob(["mic"], { type: "audio/webm" })),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
