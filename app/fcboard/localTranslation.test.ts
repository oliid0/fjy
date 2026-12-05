import { translateLocally } from "./localTranslation";
import { offlineInference } from "./offlineInference";
import { lookupLocalWord } from "./localDictionary";
vi.mock("./offlineInference", () => ({ offlineInference: vi.fn() }));
vi.mock("./localDictionary", () => ({
  lookupLocalWord: vi.fn().mockResolvedValue(undefined),
}));
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});
it("uses only the local English/Chinese model with no API settings", async () => {
  vi.mocked(offlineInference).mockResolvedValue([
    { translation_text: "你好世界" },
  ]);
  expect(
    await translateLocally(
      "Hello world",
      "zh-CN",
      new AbortController().signal,
    ),
  ).toEqual({ language: "en", translation: "你好世界" });
  expect(offlineInference).toHaveBeenCalledWith(
    { kind: "translation", text: "Hello world", source: "en", target: "zh" },
    expect.any(AbortSignal),
  );
});
it("preserves all text while bounding long inputs into sequential chunks", async () => {
  vi.mocked(offlineInference).mockResolvedValue([
    { translation_text: "translated" },
  ]);
  const text = "你好，世界。".repeat(50);
  await translateLocally(text, "en-US", new AbortController().signal);
  expect(
    vi
      .mocked(offlineInference)
      .mock.calls.map(([task]) =>
        task.kind === "translation" ? task.text : "",
      )
      .join(""),
  ).toBe(text);
  expect(
    vi
      .mocked(offlineInference)
      .mock.calls.every(
        ([task]) => task.kind === "translation" && task.text.length <= 81,
      ),
  ).toBe(true);
});
it("reports missing language pairs and aborts without a remote fallback", async () => {
  await expect(
    translateLocally("hello", "ja", new AbortController().signal),
  ).rejects.toThrow();
  const controller = new AbortController();
  controller.abort();
  await expect(
    translateLocally("hello", "zh", controller.signal),
  ).rejects.toThrow();
  expect(offlineInference).not.toHaveBeenCalled();
});

it("gives the model ten seconds before looking up a single word", async () => {
  vi.useFakeTimers();
  vi.mocked(offlineInference).mockImplementationOnce(
    () => new Promise(() => {}),
  );
  vi.mocked(lookupLocalWord).mockResolvedValueOnce("喂");
  const result = translateLocally(
    "hello",
    "zh-CN",
    new AbortController().signal,
  );
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(9999);
  expect(offlineInference).toHaveBeenCalledTimes(1);
  expect(lookupLocalWord).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(result).resolves.toEqual({ language: "en", translation: "喂" });
  expect(vi.mocked(offlineInference).mock.calls[0][1]?.aborted).toBe(true);
});

it("uses the model for a warm single-word translation without loading the dictionary", async () => {
  vi.mocked(offlineInference).mockResolvedValue([{ translation_text: "你好" }]);
  await expect(
    translateLocally("hello", "zh-CN", new AbortController().signal),
  ).resolves.toEqual({ language: "en", translation: "你好" });
  expect(lookupLocalWord).not.toHaveBeenCalled();
});

it("keeps waiting for a sentence model after the single-word fallback deadline", async () => {
  vi.useFakeTimers();
  vi.mocked(offlineInference).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        setTimeout(() => resolve([{ translation_text: "你好吗？" }]), 11000);
      }),
  );
  const result = translateLocally(
    "how are you",
    "zh-CN",
    new AbortController().signal,
  );
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(11000);
  await expect(result).resolves.toEqual({
    language: "en",
    translation: "你好吗？",
  });
  expect(lookupLocalWord).not.toHaveBeenCalled();
});
