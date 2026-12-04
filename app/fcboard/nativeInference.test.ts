import { inferNatively } from "./nativeInference";
import { offlineInference } from "./offlineInference";

const native = vi.hoisted(() => ({ infer: vi.fn(), cancel: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" },
  registerPlugin: () => native,
}));
vi.mock("./offlineInference", () => ({ offlineInference: vi.fn() }));
beforeEach(() => {
  vi.resetAllMocks();
  native.cancel.mockResolvedValue(undefined);
});
it("sends only text to the native translator", async () => {
  native.infer.mockResolvedValue({ language: "en", translation: "你好" });
  const task = {
    kind: "translation",
    source: "en",
    target: "zh",
    text: "hello",
  } as const;
  await expect(
    inferNatively(task, new AbortController().signal),
  ).resolves.toEqual({
    language: "en",
    translation: "你好",
  });
  expect(native.infer).toHaveBeenCalledWith({
    id: expect.any(String),
    ...task,
  });
  expect(offlineInference).not.toHaveBeenCalled();
});
it("cancels its own process request immediately and discards the late result", async () => {
  let finish!: (value: { translation: string }) => void;
  native.infer.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const controller = new AbortController();
  const result = inferNatively(
    { kind: "translation", source: "en", target: "zh", text: "hello" },
    controller.signal,
  );
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await rejected;
  expect(native.cancel).toHaveBeenCalledWith({
    id: native.infer.mock.calls[0][0].id,
  });
  finish({ translation: "late" });
  await Promise.resolve();
  expect(offlineInference).not.toHaveBeenCalled();
});
it("reports a process failure without launching a browser worker", async () => {
  native.infer.mockRejectedValueOnce(new Error("process lost"));
  await expect(
    inferNatively(
      { kind: "translation", source: "en", target: "zh", text: "hello" },
      new AbortController().signal,
    ),
  ).rejects.toThrow("process lost");
  expect(offlineInference).not.toHaveBeenCalled();
});
