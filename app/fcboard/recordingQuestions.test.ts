import { Capacitor } from "@capacitor/core";

import { postAI } from "./aiTransport";
import { recordingBridge } from "./recordingBridge";
import { askRecording } from "./recordingQuestions";
import { defaults } from "./settings";

import type { Recording } from "./recording";

vi.mock("./aiTransport", async (original) => ({
  ...(await original<typeof import("./aiTransport")>()),
  postAI: vi.fn(),
}));

vi.mock("./recordingBridge", () => ({
  recordingBridge: { extractFrame: vi.fn() },
  isStoredRecordingTrack: (track: object) => "storedId" in track,
  recordingTrackArgs: (track: { size: number; type: string }) => ({
    size: track.size,
    mime: track.type,
  }),
}));

const blob = { storedId: "screen", size: 8820, type: "video/mp4" };
const item: Recording = {
  id: "recording",
  duration: 360,
  created: 0,
  mode: "combined",
  blob,
  cameraBlob: { ...blob, storedId: "camera" },
  summary: "",
  transcript: [{ time: 200, speaker: "A", text: "正弦函数的周期是 2π。" }],
};
const stream =
  (output: object[], ...deltas: string[]) =>
  async (
    _url: string,
    _key: string,
    _body: object,
    _signal: AbortSignal,
    receive: (chunk: string) => void,
  ) => {
    for (const delta of deltas) {
      receive(
        `data: ${JSON.stringify({
          type: "response.output_text.delta",
          delta,
        })}\n\n`,
      );
    }
    receive(
      `data: ${JSON.stringify({
        type: "response.completed",
        response: { id: "response-1", status: "completed", output },
      })}\n\n`,
    );
    return { status: 200, data: "", stream: true };
  };
const message = {
  type: "message",
  content: [{ type: "output_text", text: "[03:20] 正弦周期。" }],
};
const ask = (content: string) => ({
  item,
  turns: [{ role: "user" as const, content }],
  position: 200,
  language: "zh-CN",
  settings: { ...defaults, apiKey: "test-key" },
  signal: new AbortController().signal,
  onText: vi.fn(),
  frames: new Map<string, string>(),
});

beforeEach(() => {
  vi.mocked(postAI).mockReset();
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
});
afterEach(() => vi.restoreAllMocks());

it("streams a time-specific spoken question using the document without decoding video", async () => {
  const extract = vi.spyOn(recordingBridge, "extractFrame");
  vi.mocked(postAI).mockImplementationOnce(stream([message], "正弦", "周期。"));
  const options = ask("3:20s 讲了什么？");
  expect(await askRecording(options)).toBe("[03:20] 正弦周期。");
  expect(options.onText.mock.calls.map(([text]) => text)).toEqual([
    "正弦",
    "正弦周期。",
    "[03:20] 正弦周期。",
  ]);
  const [url, , body] = vi.mocked(postAI).mock.calls[0];
  expect(url).toMatch(/\/responses$/);
  expect(JSON.stringify(body.input)).toContain("[03:20] [A] 正弦函数");
  expect(extract).not.toHaveBeenCalled();
});

it("returns the requested native JPEG as evidence and reuses it on a follow-up", async () => {
  const extract = vi
    .spyOn(recordingBridge, "extractFrame")
    .mockResolvedValue({ image: "data:image/jpeg;base64,AA" });
  const call = {
    type: "function_call",
    name: "get_recording_frame",
    call_id: "frame-1",
    arguments: JSON.stringify({ track: "screen", seconds: 200 }),
  };
  const options = ask("3:20 屏幕上画的是什么？");
  for (let attempt = 0; attempt < 2; attempt++) {
    vi.mocked(postAI)
      .mockImplementationOnce(stream([call]))
      .mockImplementationOnce(stream([message]));
    await askRecording(options);
  }
  expect(extract).toHaveBeenCalledTimes(1);
  expect(extract).toHaveBeenCalledWith({
    storedId: "screen",
    size: blob.size,
    mime: blob.type,
    time: 200000,
  });
  expect(vi.mocked(postAI).mock.calls[1][2]).toMatchObject({
    previous_response_id: "response-1",
    tool_choice: "none",
    input: [
      { type: "function_call_output", call_id: "frame-1" },
      {
        role: "user",
        content: [
          expect.anything(),
          { type: "input_image", image_url: "data:image/jpeg;base64,AA" },
        ],
      },
    ],
  });
});
