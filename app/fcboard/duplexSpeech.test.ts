import { waitFor } from "@testing-library/react";

import * as microphone from "./localSpeech";
import { startDuplexSpeech } from "./duplexSpeech";

import { registerCanvasCommands } from "./canvasCommands";
import { classroomCommands } from "./commands";
import { sceneAPI } from "./test/scene";
import { defaults, saveSettings } from "./settings";

import type { DuplexTurn } from "./duplexSpeech";

const mocks = vi.hoisted(() => ({
  engine: {
    addListener: vi.fn(),
    start: vi.fn(),
    send: vi.fn(),
    stop: vi.fn(),
    interruptAudio: vi.fn(),
  },
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios" },
  registerPlugin: () => mocks.engine,
}));
let receive: (message: {
  session: string;
  event: Record<string, unknown>;
}) => void;
let session: string;
const emit = (event: Record<string, unknown>, id = session) =>
  receive({ session: id, event });
const view = () => ({ caption: vi.fn(), state: vi.fn(), error: vi.fn() });
const events = () => mocks.engine.send.mock.calls.map(([input]) => input.event);
beforeEach(() => {
  vi.resetAllMocks();
  saveSettings({ ...defaults, speechKey: "speech-key" }, false);
  mocks.engine.addListener.mockImplementation(async (_name, callback) => {
    receive = callback;
    return { remove: vi.fn() };
  });
  mocks.engine.start.mockImplementation(async (options) => {
    session = options.session;
    return { session };
  });
  mocks.engine.send.mockImplementation(async ({ event }) => {
    if (event.type === "response.cancel") {
      queueMicrotask(() => emit({ type: "response.canceled" }));
    }
  });
  mocks.engine.stop.mockResolvedValue(undefined);
  mocks.engine.interruptAudio.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  sessionStorage.clear();
});

it("starts an output-only session with official mute, selected voice and speed, without audio/video input", async () => {
  saveSettings(
    {
      ...defaults,
      speechKey: "speech-key",
      speechVoice: "my-voice",
      speechSpeed: 20,
    },
    false,
  );
  const handle = await startDuplexSpeech(view());
  try {
    expect(mocks.engine.start.mock.calls[0][0]).toMatchObject({
      configuration: {
        session: {
          model: "1.2.6.1",
          audio: { output: { voice: "my-voice", speed: 20 } },
          tools: [expect.objectContaining({ name: "read_agent_turn" })],
        },
      },
    });
    expect(mocks.engine.start.mock.calls[0][0]).not.toHaveProperty("capture");
    expect(events().map((event) => event.type)).toEqual([
      "input_audio_mute.commit",
    ]);
  } finally {
    await handle.cancel();
  }
});

it("streams unfinished clauses once and closes the buffer without repeating text", async () => {
  const handle = await startDuplexSpeech(view());
  try {
    const reply = handle.reply();
    const fragments = () =>
      events()
        .filter((event) => event.type === "speech_text_buffer.append")
        .map((event) => event.text);
    reply.update("白板上有");
    await waitFor(() => expect(fragments()).toEqual(["白板上有"]));
    reply.update("白板上有两个圆，");
    await waitFor(() => expect(fragments()).toEqual(["白板上有", "两个圆，"]));
    await reply.finish("白板上有两个圆，大小不同。");
    expect(fragments()).toEqual(["白板上有", "两个圆，", "大小不同。"]);
    expect(events().at(-1)).toMatchObject({
      type: "speech_text_buffer.commit",
      text: "",
    });
  } finally {
    await handle.cancel();
  }
});

it("replaces actual editable geometry while old audio continues, interrupting only when the new result text arrives", async () => {
  const api = sceneAPI();
  api.updateScene({ elements: [] });
  const release = registerCanvasCommands(api);
  const handle = await startDuplexSpeech(view());
  try {
    const first = (await classroomCommands.execute({
      name: "canvas.ink",
      args: {
        strokes: [
          [
            [100, 200],
            [150, 100],
            [200, 200],
            [100, 200],
          ],
        ],
        select: false,
      },
    })) as { ids: string[] };
    expect(api.getSceneElements()[0].type).toBe("freedraw");
    const old = handle.reply();
    old.update("我已经画。");
    await waitFor(() =>
      expect(events().some((event) => event.text === "我已经画。")).toBe(true),
    );
    const next = handle.reply();
    expect(mocks.engine.interruptAudio).toHaveBeenCalledTimes(0);
    await classroomCommands.execute({
      name: "canvas.erase",
      args: { ids: first.ids },
    });
    const second = (await classroomCommands.execute({
      name: "canvas.ink",
      args: {
        strokes: [
          [
            [100, 100],
            [200, 100],
            [200, 200],
            [100, 200],
            [100, 100],
          ],
        ],
        select: false,
      },
    })) as { ids: string[] };
    expect(api.getSceneElements().map((element) => element.id)).toEqual(
      second.ids,
    );
    expect(api.getSceneElements()[0]).toMatchObject({
      type: "freedraw",
      width: 100,
      height: 100,
    });
    expect(mocks.engine.interruptAudio).toHaveBeenCalledTimes(0);
    next.update("好的，已改成正方形");
    await next.finish("好的，已改成正方形");
    old.update("我已经画好了三角形");
    await old.finish("我已经画好了三角形");
    expect(mocks.engine.interruptAudio).toHaveBeenCalledTimes(1);
    expect(
      events()
        .filter((event) => event.type === "speech_text_buffer.append")
        .at(-1)?.text,
    ).toBe("好的，已改成正方形");
  } finally {
    await handle.cancel();
    release();
  }
});

it("keeps agent captions when the speech service emits its own text", async () => {
  const callbacks = view();
  const handle = await startDuplexSpeech(callbacks);
  try {
    await handle.speak("我已经画好了。");
    emit({ type: "response.output_text.delta", delta: "看不到白板" });
    emit({ type: "response.output_text.done", text: "看不到白板" });
    expect(callbacks.caption.mock.calls).toEqual([["我已经画好了。"]]);
  } finally {
    await handle.cancel();
  }
});

it("holds the next reply for one cancel acknowledgement and ignores late captions", async () => {
  const callbacks = view();
  const handle = await startDuplexSpeech(callbacks);
  mocks.engine.send.mockResolvedValue(undefined);
  try {
    const old = handle.reply();
    await old.finish("Old response");
    const queuedBeforeInterrupt = handle.reply();
    const interrupt = handle.interrupt();
    const next = handle.speak("New response");
    await waitFor(() =>
      expect(
        events().filter((event) => event.type === "response.cancel"),
      ).toHaveLength(1),
    );
    emit({ type: "response.output_text.done", text: "Late old subtitle" });
    expect(callbacks.caption).not.toHaveBeenCalledWith("Late old subtitle");
    expect(events().some((event) => event.text === "New response")).toBe(false);
    emit({ type: "response.canceled" });
    await Promise.all([
      interrupt,
      next,
      queuedBeforeInterrupt.finish("Discarded pending response"),
    ]);
    expect(
      events()
        .filter((event) => event.type === "speech_text_buffer.append")
        .map((event) => event.text),
    ).toEqual(["Old response", "New response"]);
    emit({ type: "response.output_text.done", text: "New response" });
    expect(callbacks.caption).toHaveBeenLastCalledWith("New response");
  } finally {
    await handle.cancel();
  }
});

it("reopens and mutes each disconnected output session without taking the microphone", async () => {
  const handle = await startDuplexSpeech(view());
  try {
    for (let index = 0; index < 4; index++) {
      emit({ type: "session.closed" });
      await waitFor(() =>
        expect(mocks.engine.start).toHaveBeenCalledTimes(index + 2),
      );
      await waitFor(() =>
        expect(
          events().filter((event) => event.type === "input_audio_mute.commit"),
        ).toHaveLength(index + 2),
      );
    }
  } finally {
    await handle.cancel();
  }
});

it("ignores events after close and cancels only the current reply on abort", async () => {
  const callbacks = view();
  const handle = await startDuplexSpeech(callbacks);
  const abort = new AbortController();
  const reply = handle.reply(abort.signal);
  reply.update("正在讲解。");
  await waitFor(() =>
    expect(events().some((event) => event.text === "正在讲解。")).toBe(true),
  );
  abort.abort();
  reply.update("不可播报");
  await reply.finish("不可播报");
  await handle.cancel();
  emit({ type: "response.output_text.done", text: "late" });
  expect(callbacks.caption).not.toHaveBeenCalledWith("late");
  expect(events().some((event) => event.text === "不可播报")).toBe(false);
});

it("reports a failed speech submission to the caller instead of silently committing an empty response", async () => {
  const callbacks = view();
  const handle = await startDuplexSpeech(callbacks);
  try {
    mocks.engine.send.mockRejectedValueOnce(
      new Error("speech output disconnected"),
    );
    const reply = handle.reply();
    reply.update("已完成");
    await expect(reply.finish("已完成")).rejects.toThrow(
      "speech output disconnected",
    );
    expect(callbacks.error).toHaveBeenCalledWith("speech output disconnected");
  } finally {
    await handle.cancel();
  }
});

it("keeps PCM input open during playback and submits each final transcript once", async () => {
  let pcm!: microphone.PCMSpeechTransport;
  const mic = vi
    .spyOn(microphone, "startPCMSpeech")
    .mockImplementation(async (transport) => {
      pcm = transport;
      await pcm.start();
      const stop = async () => {
        await pcm.stop({ session });
      };
      return { stop, cancel: stop };
    });
  const handle = await startDuplexSpeech(view());
  const transcript = vi.fn();
  try {
    const capture = await handle.listen(transcript, vi.fn());
    await handle.speak("第一步完成");
    emit({ type: "response.output_audio.started" });
    emit({ type: "audio.playing", playing: true });
    emit({ type: "response.canceled" });
    expect(handle.busy()).toBe(true);
    emit({ type: "audio.playing", playing: false });
    expect(handle.busy()).toBe(false);
    await pcm.push({ session, pcm: "AA==", sampleRate: 16000 });
    expect(events()).toContainEqual(
      expect.objectContaining({
        type: "input_audio_buffer.append",
        audio: "AA==",
      }),
    );
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      delta: "继续",
    });
    const final = {
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "one",
      transcript: "继续",
    };
    emit(final);
    emit(final);
    const turn = transcript.mock.lastCall![2] as DuplexTurn;
    expect(turn.id).toBe("one");
    expect(transcript.mock.calls.filter(([, isFinal]) => isFinal)).toHaveLength(
      1,
    );
    emit({
      type: "response.function_call_arguments.done",
      question_id: "stale",
      name: "read_agent_turn",
      call_id: "stale-call",
      arguments: JSON.stringify({ user_text: "继续" }),
    });
    await turn.finish({ state: "completed", answer: "继续下一页了。" });
    expect(
      events().filter((e) => e.type === "conversation.item.create"),
    ).toHaveLength(0);
    const call = {
      type: "response.function_call_arguments.done",
      items: [
        {
          name: "read_agent_turn",
          call_id: "read-one",
          arguments: '{"user_text":"继续"}',
        },
      ],
    };
    emit(call);
    emit(call);
    expect(transcript.mock.calls.filter(([, isFinal]) => isFinal)).toHaveLength(
      1,
    );
    expect(
      events().filter((event) => event.type === "conversation.item.create"),
    ).toEqual([
      expect.objectContaining({
        question_id: "one",
        items: [
          {
            role: "tool",
            call_id: "read-one",
            content: [
              {
                type: "input_text",
                text: '{"state":"completed","answer":"继续下一页了。"}',
              },
            ],
          },
        ],
      }),
    ]);
    await capture.cancel();
    expect(events().at(-1)?.type).toBe("input_audio_mute.commit");
  } finally {
    await handle.cancel();
    mic.mockRestore();
  }
});

it("submits a revised board question once and ignores unscheduled assistant subtitles", async () => {
  const mic = vi
    .spyOn(microphone, "startPCMSpeech")
    .mockImplementation(async (transport) => {
      await transport.start();
      return {
        stop: vi.fn().mockResolvedValue(undefined),
        cancel: vi.fn().mockResolvedValue(undefined),
      };
    });
  const callbacks = view();
  const handle = await startDuplexSpeech(callbacks);
  try {
    const transcript = vi.fn();
    await handle.listen(transcript, vi.fn());
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      delta: "能看到",
    });
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      delta: "能看到白板内容吗",
    });
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "board",
    });
    emit({ type: "response.output_text.delta", delta: "看不到任何东西" });
    emit({ type: "response.output_text.done", text: "看不到任何东西" });
    const turn = transcript.mock.lastCall![2] as DuplexTurn;
    expect(transcript).toHaveBeenLastCalledWith("能看到白板内容吗", true, turn);
    expect(callbacks.caption).not.toHaveBeenCalled();
    expect(handle.busy()).toBe(true);
    emit({
      type: "response.function_call_arguments.done",
      name: "read_agent_turn",
      call_id: "board-question",
      arguments: JSON.stringify({ user_text: "能看到白板内容吗？" }),
    });
    await turn.finish({
      state: "completed",
      answer: "白板上有两个圆。左边的是蓝色。",
    });
    const result = events().find((e) => e.type === "conversation.item.create");
    expect(result?.question_id).toBe("board");
    expect(result?.items[0].content[0].text).toBe(
      JSON.stringify({
        state: "completed",
        answer: "白板上有两个圆。左边的是蓝色。",
      }),
    );
    emit({
      type: "response.output_text.done",
      text: "我看到两个圆，左边那个是蓝色的。",
      agent_reply: true,
    });
    expect(callbacks.caption).toHaveBeenLastCalledWith(
      "我看到两个圆，左边那个是蓝色的。",
    );
    emit({ type: "response.output_audio.done" });
    expect(handle.busy()).toBe(false);
  } finally {
    await handle.cancel();
    mic.mockRestore();
  }
});

it("reports running work, then returns the result to a new read call in the same round", async () => {
  let pcm!: microphone.PCMSpeechTransport;
  const mic = vi
    .spyOn(microphone, "startPCMSpeech")
    .mockImplementation(async (transport) => {
      pcm = transport;
      await transport.start();
      return { stop: vi.fn(), cancel: vi.fn().mockResolvedValue(undefined) };
    });
  const callbacks = view();
  const viewCaption = callbacks.caption;
  const handle = await startDuplexSpeech(callbacks);
  vi.useFakeTimers();
  try {
    const receive = vi.fn();
    await handle.listen(receive, vi.fn());
    emit({ type: "audio.local_activity", speaking: true });
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      delta: "Explain this slide in English",
    });
    emit({ type: "audio.local_activity", speaking: false });
    await vi.advanceTimersByTimeAsync(300);
    expect(
      events().filter((e) => e.type === "input_audio_buffer.commit"),
    ).toHaveLength(1);
    await pcm.push({ session, pcm: "AA==", sampleRate: 16000 });
    expect(events().at(-1)?.type).toBe("input_audio_buffer.append");
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "slide",
      text: "Explain this slide in English.",
    });
    const turn = receive.mock.lastCall![2] as DuplexTurn;
    emit({
      type: "response.function_call_arguments.done",
      items: [
        {
          name: "read_agent_turn",
          call_id: "slide-read",
          arguments: '{"user_text":"Explain this slide in English"}',
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(
      events().find((e) => e.type === "conversation.item.create")?.items[0]
        .content[0].text,
    ).toBe('{"state":"running"}');
    expect(events().some((e) => e.type === "speech_text_buffer.append")).toBe(
      false,
    );
    const progress = "I’ll look at the slide.";
    emit({
      type: "response.output_text.delta",
      agent_reply: true,
      delta: progress,
    });
    emit({ type: "audio.playing", playing: true });
    const finalCall = {
      type: "response.function_call_arguments.done",
      question_id: "slide",
      items: [
        {
          name: "read_agent_turn",
          call_id: "slide-result",
          arguments: '{"user_text":"Explain this slide in English"}',
        },
      ],
    };
    emit(finalCall);
    emit(finalCall);
    emit({
      ...finalCall,
      question_id: "cancelled-slide",
      items: [{ ...finalCall.items[0], call_id: "old-result" }],
    });
    const outputs = () =>
      events().filter((event) => event.type === "conversation.item.create");
    expect(outputs()).toHaveLength(1);
    const answer = "The slide shows two intersecting lines.";
    await turn.finish({ state: "completed", answer }, answer);
    expect(outputs()).toHaveLength(2);
    expect(outputs()[1]).toMatchObject({
      question_id: "slide",
      items: [
        {
          call_id: "slide-result",
          role: "tool",
          content: [
            {
              type: "input_text",
              text: JSON.stringify({ state: "completed", answer }),
            },
          ],
        },
      ],
    });
    emit({
      type: "response.output_text.delta",
      agent_reply: true,
      delta: ` ${answer}`,
    });
    await vi.advanceTimersByTimeAsync(120);
    expect(viewCaption).toHaveBeenLastCalledWith(`${progress} ${answer}`);
    expect(receive.mock.calls.filter(([, final]) => final)).toHaveLength(1);
    expect(
      events().some((event) => event.type === "speech_text_buffer.append"),
    ).toBe(false);
  } finally {
    await handle.cancel();
    mic.mockRestore();
  }
});
