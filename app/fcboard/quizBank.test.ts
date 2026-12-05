import * as ai from "./ai";
import * as documentReader from "./documentReader";
import { recognizeLocalHandwriting } from "./localOcr";
import { readQuizBank } from "./quizBank";

vi.mock("./localOcr", () => ({ recognizeLocalHandwriting: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it("reads an Android scanned question-bank page via visual chat", async () => {
  vi.stubEnv("VITE_NATIVE_INFERENCE", "true");
  const image = new Blob(["scan"], { type: "image/png" });
  const close = vi.fn();
  vi.spyOn(documentReader, "openDocumentReader").mockResolvedValue({
    pages: [{ index: 0, name: "1" }],
    showThumbnails: false,
    render: vi.fn().mockResolvedValue({ ratio: 1, text: "", image }),
    close,
  });
  const chat = vi
    .spyOn(ai, "chat")
    .mockResolvedValue(JSON.stringify({ text: "1. 1+1=?\n答案：2" }));
  const file = new File([image], "题库.png", { type: image.type });
  const signal = new AbortController().signal;
  await expect(readQuizBank(file, signal)).resolves.toEqual({
    name: file.name,
    text: "1. 1+1=?\n答案：2",
  });
  expect(chat).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(chat.mock.calls[0][0])).toContain(
    "data:image/png;base64,",
  );
  expect(chat.mock.calls[0][1]).toBe(signal);
  expect(recognizeLocalHandwriting).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

it("uses the existing document text without OCR or chat on Android", async () => {
  vi.stubEnv("VITE_NATIVE_INFERENCE", "true");
  const render = vi.fn();
  vi.spyOn(documentReader, "openDocumentReader").mockResolvedValue({
    pages: [{ index: 0, name: "1" }],
    showThumbnails: false,
    render,
    text: async () => "1. 1+1=?",
    close: vi.fn(),
  });
  const chat = vi.spyOn(ai, "chat");
  const file = new File(["PDF stub"], "题库.pdf");
  await expect(
    readQuizBank(file, new AbortController().signal),
  ).resolves.toEqual({
    name: file.name,
    text: "1. 1+1=?",
  });
  expect(chat).not.toHaveBeenCalled();
  expect(render).not.toHaveBeenCalled();
});
