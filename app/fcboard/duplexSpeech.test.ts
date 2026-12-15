import { waitFor } from "@testing-library/react";

import { startDuplexSpeech } from "./duplexSpeech";

import { classroomCommands } from "./commands";
import { decodeVoiceArguments } from "./realtimeTools";
import { defaults, saveSettings } from "./settings";

import type { DuplexTurn } from "./duplexSpeech";

const mocks = vi.hoisted(() => ({
  platform: vi.fn(),
  engine: {
    addListener: vi.fn(),
    start: vi.fn(),
    send: vi.fn(),
    stop: vi.fn(),
    interruptAudio: vi.fn(),
    startMicrophone: vi.fn(),
    stopMicrophone: vi.fn(),
  },
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: mocks.platform },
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
  mocks.platform.mockReturnValue("android");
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
  mocks.engine.startMicrophone.mockResolvedValue(undefined);
  mocks.engine.stopMicrophone.mockResolvedValue(undefined);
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
          tools: [
            expect.objectContaining({ name: "read_agent_turn" }),
            expect.objectContaining({
              name: "board_command",
              parameters: expect.objectContaining({
                required: ["name", "args"],
              }),
            }),
          ],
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

it("interrupts model audio without releasing the native microphone", async () => {
  const callbacks = view();
  const handle = await startDuplexSpeech(callbacks);
  try {
    await handle.listen(vi.fn(), vi.fn());
    emit({ type: "response.output_audio.started" });
    emit({ type: "audio.playing", playing: true });
    await handle.interrupt();
    expect(mocks.engine.interruptAudio).toHaveBeenCalledWith({ session });
    expect(events().at(-1)?.type).toBe("response.cancel");
    expect(mocks.engine.stopMicrophone).not.toHaveBeenCalled();
    emit({ type: "response.output_text.done", text: "自然回复" });
    expect(callbacks.caption).toHaveBeenLastCalledWith("自然回复");
    await handle.cancel();
    emit({ type: "response.output_text.done", text: "late" });
    expect(callbacks.caption).not.toHaveBeenCalledWith("late");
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

it("reuses the preconnected socket through a manual pause and resume", async () => {
  const handle = await startDuplexSpeech(view());
  try {
    expect(mocks.engine.start).toHaveBeenCalledTimes(1);
    expect(mocks.engine.startMicrophone).not.toHaveBeenCalled();
    const capture = await handle.listen(vi.fn(), vi.fn());
    emit({ type: "response.output_audio.started" });
    await capture.stop();
    expect(mocks.engine.stopMicrophone).toHaveBeenCalledWith({ session });
    expect(mocks.engine.stop).not.toHaveBeenCalled();
    expect(events().map(({ type }) => type)).toEqual([
      "input_audio_mute.commit",
      "input_audio_unmute.commit",
      "input_audio_mute.commit",
      "response.cancel",
    ]);
    await handle.listen(vi.fn(), vi.fn());
    expect(mocks.engine.start).toHaveBeenCalledTimes(1);
    expect(mocks.engine.startMicrophone.mock.calls).toEqual([
      [{ session }],
      [{ session }],
    ]);
  } finally {
    await handle.cancel();
  }
});

it("sends a requested board frame on the same Seed-Realtime connection before the observation receipt", async () => {
  saveSettings(
    { ...defaults, speechKey: "speech-key", realtimeModel: "seed-realtime" },
    false,
  );
  const captureBoard = vi.fn().mockResolvedValue("data:image/jpeg;base64,AA==");
  const handle = await startDuplexSpeech({ ...view(), captureBoard });
  try {
    expect(mocks.engine.start.mock.lastCall?.[0].configuration).toMatchObject({
      extension: { video: { frame_format: "JPEG", frame_rate: 2 } },
      session: { model: "1.3.0.0" },
    });
    await handle.listen(vi.fn(), vi.fn());
    expect(captureBoard).not.toHaveBeenCalled();
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "讲解这页课件",
    });
    emit({
      type: "response.function_call_arguments.done",
      items: [
        {
          name: "observe_whiteboard",
          call_id: "look",
          arguments: '{"user_text":"讲解这页课件"}',
        },
      ],
    });
    await waitFor(() => expect(events().at(-1)?.items[0].call_id).toBe("look"));
    expect(events().at(-2)).toMatchObject({
      type: "input_image_buffer.append",
      image: "AA==",
    });
    expect(JSON.parse(events().at(-1)?.items[0].content[0].text).state).toBe(
      "observed",
    );
    expect(captureBoard).toHaveBeenCalledTimes(1);
    expect(mocks.engine.start).toHaveBeenCalledTimes(1);
  } finally {
    await handle.cancel();
  }
});

it("shares board and camera frames on the live connection and stops both on mute", async () => {
  vi.useFakeTimers();
  saveSettings(
    { ...defaults, speechKey: "speech-key", realtimeModel: "seed-realtime" },
    false,
  );
  const captureBoard = vi.fn().mockResolvedValue("data:image/jpeg;base64,AQ==");
  const camera = vi
    .fn()
    .mockResolvedValueOnce("")
    .mockResolvedValue("data:image/jpeg;base64,Ag==");
  const handle = await startDuplexSpeech({
    ...view(),
    captureBoard,
    openCamera: () => camera,
  });
  try {
    const input = await handle.listen(vi.fn(), vi.fn());
    const frames = () =>
      events()
        .filter(({ type }) => type === "input_image_buffer.append")
        .map(({ image }) => image);
    await vi.advanceTimersByTimeAsync(3500);
    expect(frames()).toEqual([
      "AQ==",
      "AQ==",
      "AQ==",
      "Ag==",
      "AQ==",
      "Ag==",
      "AQ==",
    ]);
    expect(camera).toHaveBeenCalledWith(false);
    await input.stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(frames()).toHaveLength(7);
  } finally {
    await handle.cancel();
  }
});

it("returns a vision agent’s camera answer to Seeduplex and releases the camera on mute", async () => {
  const frame = "data:image/jpeg;base64,AA==";
  const question = "讲解镜头前的题";
  const describeFrame = vi.fn().mockResolvedValue("答案是四");
  const openCamera = vi.fn((_signal: AbortSignal) => async () => frame);
  const handle = await startDuplexSpeech({
    ...view(),
    openCamera,
    describeFrame,
  });
  try {
    const input = await handle.listen(vi.fn(), vi.fn());
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: question,
    });
    emit({
      type: "response.function_call_arguments.done",
      items: [
        {
          name: "observe_camera",
          call_id: "camera",
          arguments: JSON.stringify({ user_text: question }),
        },
      ],
    });
    await waitFor(() =>
      expect(events().at(-1)?.items?.[0]?.call_id).toBe("camera"),
    );
    expect(describeFrame).toHaveBeenCalledWith(
      frame,
      question,
      expect.any(AbortSignal),
    );
    expect(JSON.parse(events().at(-1)?.items[0].content[0].text)).toMatchObject(
      { state: "completed", answer: "答案是四" },
    );
    await input.stop();
    expect(openCamera.mock.calls[0][0].aborted).toBe(true);
  } finally {
    await handle.cancel();
  }
});

it("reconnects the Android microphone and resumes the server dialogue without replaying wake audio", async () => {
  mocks.platform.mockReturnValue("android");
  const handle = await startDuplexSpeech(view());
  try {
    const previous = session;
    emit({ type: "session.created", session: { id: "server-dialogue" } });
    const transcript = vi.fn();
    const capture = await handle.listen(transcript, vi.fn(), ["AA=="]);
    expect(mocks.engine.startMicrophone.mock.calls).toEqual([
      [{ session: previous }],
    ]);
    emit({ type: "session.closed" });
    await waitFor(() =>
      expect(mocks.engine.startMicrophone).toHaveBeenCalledTimes(2),
    );
    expect(session).not.toBe(previous);
    expect(mocks.engine.start.mock.lastCall?.[0].configuration.session.id).toBe(
      "server-dialogue",
    );
    expect(mocks.engine.startMicrophone.mock.lastCall?.[0]).toEqual({
      session,
    });
    expect(
      events().filter(({ type }) => type === "input_audio_buffer.append"),
    ).toHaveLength(1);
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      delta: "已恢复",
    });
    expect(transcript).toHaveBeenCalledWith("已恢复", false);
    await capture.stop();
    expect(events().at(-1)?.type).toBe("input_audio_mute.commit");
    expect(mocks.engine.stopMicrophone.mock.lastCall?.[0]).toEqual({ session });
  } finally {
    await handle.cancel();
  }
});

it("lets the model request verified background results and cancels stale waiting on user speech", async () => {
  let firstSignal!: AbortSignal;
  let finishFirst!: (value: { state: "completed"; answer: string }) => void;
  const readTask = vi
    .fn<NonNullable<Parameters<typeof startDuplexSpeech>[0]["readTask"]>>()
    .mockImplementationOnce((_id, _wait, signal) => {
      firstSignal = signal;
      return new Promise((resolve) => {
        finishFirst = resolve;
      });
    })
    .mockResolvedValueOnce({
      state: "task_list",
      tasks: [{ id: "slide", prompt: "讲解课件", state: "running" }],
    })
    .mockResolvedValueOnce({ state: "completed", answer: "两条直线相交。" });
  const handle = await startDuplexSpeech({ ...view(), readTask });
  try {
    const transcript = vi.fn();
    await handle.listen(transcript, vi.fn());
    const query = (id: string, wait: boolean, taskId?: string) =>
      emit({
        type: "response.function_call_arguments.done",
        items: [
          {
            name: "read_agent_task",
            call_id: id,
            arguments: JSON.stringify({
              task_id: taskId,
              wait_for_result: wait,
            }),
          },
        ],
      });
    query("wait-query", true, "slide");
    query("wait-query", true, "slide");
    expect(readTask).toHaveBeenCalledTimes(1);
    expect(
      events().some(({ type }) => type === "conversation.item.create"),
    ).toBe(false);
    emit({ type: "input_audio_buffer.speech_started" });
    expect(firstSignal.aborted).toBe(true);
    finishFirst({ state: "completed", answer: "已打断的结果" });
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "follow-up",
      transcript: "刚才的课件是什么？",
    });
    query("list-query", true);
    await waitFor(() =>
      expect(events().at(-1)?.items[0].call_id).toBe("list-query"),
    );
    expect(JSON.parse(events().at(-1)?.items[0].content[0].text)).toEqual({
      state: "task_list",
      tasks: [{ id: "slide", prompt: "讲解课件", state: "running" }],
    });
    query("completed-query", false, "slide");
    await waitFor(() =>
      expect(events().at(-1)?.items[0].call_id).toBe("completed-query"),
    );
    expect(JSON.parse(events().at(-1)?.items[0].content[0].text)).toEqual({
      state: "completed",
      answer: "两条直线相交。",
    });
    expect(
      events().filter(({ type }) => type === "conversation.item.create"),
    ).toHaveLength(2);
    expect(readTask.mock.calls.map(([id, wait]) => [id, wait])).toEqual([
      ["slide", true],
      [undefined, false],
      ["slide", false],
    ]);
    expect(mocks.engine.start).toHaveBeenCalledTimes(1);
    expect(mocks.engine.stopMicrophone).not.toHaveBeenCalled();
  } finally {
    await handle.cancel();
  }
});

it("executes a direct control on final recognition and hands the same result to the later tool call", async () => {
  mocks.platform.mockReturnValue("android");
  const handle = await startDuplexSpeech({
    ...view(),
    shortcut: (text) =>
      text === "打开计时器"
        ? { name: "tools.timer", args: { action: "open" } }
        : undefined,
  });
  try {
    const transcript = vi.fn();
    await handle.listen(transcript, vi.fn());
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      delta: "打开",
    });
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      delta: "计时器",
    });
    expect(transcript.mock.lastCall).toEqual(["打开计时器", false]);
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      question_id: "timer",
    });
    const completed = transcript.mock.calls.filter(([, final]) => final);
    expect(completed).toHaveLength(1);
    expect(completed[0][0]).toBe("打开计时器");
    const turn = completed[0][2] as DuplexTurn;
    await turn.finish({ state: "opened" });
    emit({
      type: "response.function_call_arguments.done",
      items: [
        {
          name: "read_agent_turn",
          call_id: "read-timer",
          question_id: "timer",
          arguments: '{"user_text":"打开计时器"}',
        },
      ],
    });
    await waitFor(() =>
      expect(events().at(-1)?.items[0].call_id).toBe("read-timer"),
    );
    expect(JSON.parse(events().at(-1)?.items[0].content[0].text)).toEqual({
      state: "opened",
    });
    expect(transcript.mock.calls.filter(([, final]) => final)).toHaveLength(1);
  } finally {
    await handle.cancel();
  }
});

it("keeps the native microphone open during playback and submits each final transcript once", async () => {
  const handle = await startDuplexSpeech(view());
  const transcript = vi.fn();
  try {
    const capture = await handle.listen(transcript, vi.fn());
    emit({ type: "response.output_audio.started" });
    emit({ type: "audio.playing", playing: true });
    emit({ type: "response.canceled" });
    expect(handle.busy()).toBe(true);
    emit({ type: "audio.playing", playing: false });
    expect(handle.busy()).toBe(false);
    expect(mocks.engine.stopMicrophone).not.toHaveBeenCalled();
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
    expect(transcript.mock.calls.filter(([, isFinal]) => isFinal)).toHaveLength(
      0,
    );
    emit({
      type: "response.function_call_arguments.done",
      question_id: "stale",
      name: "read_agent_turn",
      call_id: "stale-call",
      arguments: JSON.stringify({ user_text: "继续" }),
    });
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
    const turn = transcript.mock.lastCall![2] as DuplexTurn;
    expect(turn.id).toBe("one");
    expect(transcript.mock.calls.filter(([, isFinal]) => isFinal)).toHaveLength(
      1,
    );
    await turn.finish({ state: "completed", answer: "继续下一页了。" });
    expect(
      events().filter((event) => event.type === "conversation.item.create"),
    ).toEqual([
      expect.objectContaining({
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
    expect(
      events()
        .slice(-2)
        .map(({ type }) => type),
    ).toEqual(["input_audio_mute.commit", "response.cancel"]);
    expect(mocks.engine.stop).not.toHaveBeenCalled();
  } finally {
    await handle.cancel();
  }
});

it("replaces cumulative microphone hypotheses through punctuation and word corrections", async () => {
  const handle = await startDuplexSpeech(view());
  try {
    const transcript = vi.fn();
    await handle.listen(transcript, vi.fn());
    const revisions = [
      "在左上角写",
      "在左上角写流动定律在居中位置写第一节课",
      "在左上角写流动定律，在居中位置写第一节课。",
      "在左上角写牛顿定律，在居中位置写第一节课。",
    ];
    for (const delta of revisions) {
      emit({
        type: "conversation.item.input_audio_transcription.delta",
        delta,
      });
    }
    expect(transcript.mock.calls).toEqual(
      revisions.map((text) => [text, false]),
    );
  } finally {
    await handle.cancel();
  }
});

it("submits a revised board question once and displays the model reply", async () => {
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
    expect(transcript.mock.calls.filter(([, isFinal]) => isFinal)).toHaveLength(
      0,
    );
    emit({
      type: "response.function_call_arguments.done",
      name: "read_agent_turn",
      call_id: "board-question",
      arguments: JSON.stringify({ user_text: "能看到白板内容吗？" }),
    });
    const turn = transcript.mock.lastCall![2] as DuplexTurn;
    expect(transcript).toHaveBeenLastCalledWith("能看到白板内容吗", true, turn);
    expect(handle.busy()).toBe(true);
    await turn.finish({
      state: "completed",
      answer: "白板上有两个圆。左边的是蓝色。",
    });
    const result = events().find((e) => e.type === "conversation.item.create");
    expect(result?.items[0].call_id).toBe("board-question");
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
  }
});

it("keeps the first call for slow work and answers every new read without repeating it", async () => {
  const callbacks = view();
  const viewCaption = callbacks.caption;
  const handle = await startDuplexSpeech(callbacks);
  vi.useFakeTimers();
  try {
    const receive = vi.fn();
    await handle.listen(receive, vi.fn());
    emit({ type: "input_audio_buffer.speech_started" });
    emit({
      type: "conversation.item.input_audio_transcription.delta",
      delta: "Explain this slide in English",
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(
      events().filter((e) => e.type === "input_audio_buffer.commit"),
    ).toHaveLength(0);
    expect(mocks.engine.stopMicrophone).not.toHaveBeenCalled();
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "slide",
      text: "Explain this slide in English.",
    });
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
    const turn = receive.mock.lastCall![2] as DuplexTurn;
    await vi.advanceTimersByTimeAsync(6000);
    expect(events().some((e) => e.type === "conversation.item.create")).toBe(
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
    expect(outputs()).toHaveLength(0);
    const answer = "The slide shows two intersecting lines.";
    await turn.finish({ state: "completed", answer }, answer);
    expect(outputs()).toHaveLength(0);
    emit({ type: "response.output_audio.done" });
    emit({ type: "audio.playing", playing: false });
    expect(outputs()).toHaveLength(1);
    expect(outputs()[0]).toMatchObject({
      items: [
        { call_id: "slide-read", role: "tool" },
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
      events().filter(
        (event) => event.type === "speech_text_buffer.replacement.append",
      ),
    ).toHaveLength(1);
  } finally {
    await handle.cancel();
  }
});

it("binds an early screen observation to its final transcript and delegates oversized frames once", async () => {
  saveSettings(
    { ...defaults, speechKey: "speech-key", realtimeModel: "seed-realtime" },
    false,
  );
  const image = `data:image/jpeg;base64,${"A".repeat(256004)}`;
  const captureBoard = vi.fn().mockResolvedValue(image);
  const describeFrame = vi
    .fn()
    .mockResolvedValue("The slide explains gravity.");
  const handle = await startDuplexSpeech({
    ...view(),
    captureBoard,
    describeFrame,
  });
  try {
    await handle.listen(vi.fn(), vi.fn());
    emit({ type: "input_audio_buffer.speech_started", question_id: "page" });
    const call = {
      type: "response.function_call_arguments.done",
      question_id: "page",
      items: [
        {
          name: "observe_whiteboard",
          call_id: "page-read",
          arguments: JSON.stringify({ user_text: "讲解课件" }),
        },
      ],
    };
    emit(call);
    expect(describeFrame).not.toHaveBeenCalled();
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      question_id: "page",
      transcript: "讲解这页课件",
    });
    await waitFor(() =>
      expect(events().at(-1)?.items?.[0].call_id).toBe("page-read"),
    );
    emit(call);
    expect(describeFrame).toHaveBeenCalledTimes(1);
    expect(describeFrame).toHaveBeenCalledWith(
      image,
      "讲解这页课件",
      expect.any(AbortSignal),
    );
    expect(events().at(-1)?.items[0].content[0].text).toContain("gravity");
  } finally {
    await handle.cancel();
  }
});

it("keeps sending the screen at the negotiated rate without a camera provider", async () => {
  vi.useFakeTimers();
  saveSettings(
    { ...defaults, speechKey: "speech-key", realtimeModel: "seed-realtime" },
    false,
  );
  const captureBoard = vi.fn().mockResolvedValue("data:image/jpeg;base64,AQ==");
  const handle = await startDuplexSpeech({ ...view(), captureBoard });
  try {
    const input = await handle.listen(vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(1500);
    expect(captureBoard).toHaveBeenCalledTimes(3);
    await input.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(captureBoard).toHaveBeenCalledTimes(3);
  } finally {
    await handle.cancel();
  }
});

it.each([true, false])(
  "answers a malformed call once and only covers missing speech (model replied %s)",
  async (replied) => {
    const handle = await startDuplexSpeech(view());
    try {
      await handle.listen(vi.fn(), vi.fn());
      vi.useFakeTimers();
      const event = {
        type: "response.function_call_arguments.done",
        name: "read_agent_turn",
        call_id: "bad-json",
        arguments: "{",
      };
      emit(event);
      emit(event);
      await vi.advanceTimersByTimeAsync(10);
      const receipts = events()
        .flatMap((item) => item.items ?? [])
        .filter((item) => item.call_id === "bad-json");
      expect(receipts).toHaveLength(1);
      expect(JSON.parse(receipts[0].content[0].text).state).toBe("failed");
      await vi.advanceTimersByTimeAsync(1600);
      emit({ type: "response.output_audio.started" });
      if (replied) {
        await vi.advanceTimersByTimeAsync(700);
        emit({ type: "audio.playing", playing: true });
      }
      await vi.advanceTimersByTimeAsync(2300);
      expect(
        events().filter(
          (e) => e.type === "speech_text_buffer.replacement.commit",
        ),
      ).toHaveLength(replied ? 0 : 1);
      expect(mocks.engine.stopMicrophone).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await handle.cancel();
    }
  },
);

it.each([
  [
    "Crée un cube que je peux tourner",
    { name: "tools.insert", args: { kind: "cube", rotation: [0, 45, 0] } },
    { name: "tools.insert", args: { kind: "cube" } },
  ],
  [
    "Zeichne y gleich x",
    { name: "math.plot", args: { expression: "x" } },
    { name: "math.plot", args: { expression: "x" } },
  ],
  ["画一个立方体和 y=x", {}, undefined],
] as const)(
  "uses the final transcript and one verified receipt for %s",
  async (text, args, expected) => {
    const handle = await startDuplexSpeech(view());
    try {
      const transcript = vi.fn();
      await handle.listen(transcript, vi.fn());
      emit({
        type: "conversation.item.input_audio_transcription.completed",
        transcript: text,
      });
      const request = {
        type: "response.function_call_arguments.done",
        name: expected ? "board_command" : "read_agent_turn",
        call_id: "operation",
        arguments: JSON.stringify(
          expected ? args : { user_text: "A paraphrase" },
        ),
      };
      emit(request);
      const turn = transcript.mock.lastCall![2] as DuplexTurn;
      expect(transcript).toHaveBeenLastCalledWith(text, true, turn);
      expect(turn.command).toEqual(expected);
      await turn.finish({ state: "completed" });
      emit(request);
      emit({ ...request, call_id: "read-again" });
      expect(transcript.mock.calls.filter(([, final]) => final)).toHaveLength(
        1,
      );
      expect(
        events()
          .flatMap((e) => e.items || [])
          .map((item) => item.call_id),
      ).toEqual(["operation", "read-again"]);
      if (expected?.name === "tools.insert") {
        emit({
          ...request,
          call_id: "extra",
          arguments: JSON.stringify({
            name: "tools.configure",
            args: { target: "cube", rotationSpeed: 1 },
          }),
        });
        expect(
          JSON.parse(events().at(-1)?.items[0].content[0].text).state,
        ).toBe("not_executed");
        expect(transcript.mock.calls.filter(([, final]) => final)).toHaveLength(
          1,
        );
      }
    } finally {
      await handle.cancel();
    }
  },
);

it("acknowledges task IDs immediately and speaks verified outcomes after an intervening timer reply", async () => {
  const resolvers = new Map<string, () => void>();
  const readTask = vi.fn(async (id: string | undefined) => {
    await new Promise<void>((resolve) => resolvers.set(id!, resolve));
    return id === "a"
      ? { state: "completed" as const, answer: "Answer is 42" }
      : { state: "failed" as const, detail: "No slide" };
  });
  const handle = await startDuplexSpeech({ ...view(), readTask });
  try {
    const transcript = vi.fn();
    await handle.listen(transcript, vi.fn());
    const request = (
      id: string,
      text: string,
      command?: DuplexTurn["command"],
    ) => {
      emit({ type: "input_audio_buffer.speech_started", question_id: id });
      emit({
        type: "conversation.item.input_audio_transcription.completed",
        question_id: id,
        transcript: text,
      });
      emit({
        type: "response.function_call_arguments.done",
        question_id: id,
        name: command ? "board_command" : "read_agent_turn",
        call_id: id,
        arguments: JSON.stringify(
          command ?? {
            user_text: text,
            role_1: "reader",
            task_1: "Read slide one",
            role_2: "reviewer",
            task_2: "Review slide two",
          },
        ),
      });
      return transcript.mock.lastCall![2] as DuplexTurn;
    };
    const work = request("work", "Explain both slides");
    expect(work.tasks).toEqual([
      { role: "reader", prompt: "Read slide one" },
      { role: "reviewer", prompt: "Review slide two" },
    ]);
    await work.finish({ state: "running", taskIds: ["a", "b"] });
    expect(readTask).toHaveBeenCalledTimes(2);
    const receipts = () => events().flatMap((event) => event.items || []);
    expect(JSON.parse(receipts()[0].content[0].text)).toEqual({
      state: "running",
      taskIds: ["a", "b"],
    });
    const timer = request("timer", "Set a five-minute timer", {
      name: "tools.timer",
      args: { action: "configure", seconds: 300 },
    });
    await timer.finish({ state: "completed", remaining: 300 });
    emit({ type: "audio.playing", playing: true });
    resolvers.get("a")!();
    await Promise.resolve();
    await Promise.resolve();
    expect(receipts().map(({ call_id }) => call_id)).toEqual(["work", "timer"]);
    emit({ type: "response.output_audio.done" });
    emit({ type: "audio.playing", playing: false });
    await waitFor(() =>
      expect(events()).toContainEqual(
        expect.objectContaining({
          type: "speech_text_buffer.replacement.append",
          text: expect.stringContaining("Answer is 42"),
        }),
      ),
    );
    expect(events().some(({ text }) => String(text).includes("No slide"))).toBe(
      false,
    );
    emit({ type: "audio.playing", playing: true });
    emit({ type: "response.output_audio.done" });
    emit({ type: "audio.playing", playing: false });
    resolvers.get("b")!();
    await waitFor(() =>
      expect(events()).toContainEqual(
        expect.objectContaining({
          type: "speech_text_buffer.replacement.append",
          text: expect.stringContaining("No slide"),
        }),
      ),
    );
    expect(receipts().map(({ call_id }) => call_id)).toEqual(["work", "timer"]);
  } finally {
    resolvers.forEach((resolve) => resolve());
    await handle.cancel();
  }
});

it("executes sequential typed selection, move and visible control operations once with actual results", async () => {
  const stop = [
    "canvas.select",
    "canvas.move",
    "canvas.style",
    "ui.interact",
  ].map((name) =>
    classroomCommands.register(name, "Available real command", () => {}),
  );
  const handle = await startDuplexSpeech(view());
  try {
    const transcript = vi.fn();
    await handle.listen(transcript, vi.fn());
    const { tools } = mocks.engine.start.mock.calls[0][0].configuration.session;
    const style = tools.find(
      (tool: { name: string }) => tool.name === "board_style",
    ).parameters.properties;
    expect(style.fontWeight).toEqual({
      type: "integer",
      description: expect.stringContaining("400, 700"),
    });
    expect(style.fontFamily).not.toHaveProperty("enum");
    expect(style.target.enum).toEqual(["pen", "selection"]);
    emit({ type: "input_audio_buffer.speech_started", question_id: "group" });
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      question_id: "group",
      transcript: "Select and move the square, then adjust the shown control.",
    });
    const call = (name: string, id: string, args: Record<string, unknown>) =>
      emit({
        type: "response.function_call_arguments.done",
        question_id: "group",
        name,
        call_id: id,
        arguments: JSON.stringify(args),
      });
    call("board_select", "select", { ids: ["square"] });
    const select = transcript.mock.lastCall![2] as DuplexTurn;
    expect(select.command).toEqual({
      name: "canvas.select",
      args: { ids: ["square"] },
    });
    await select.finish({ state: "completed", ids: ["square"] });
    call("board_move", "move", { ids: '["square"]', dx: "100", dy: -15 });
    const move = transcript.mock.lastCall![2] as DuplexTurn;
    expect(move.command).toEqual({
      name: "canvas.move",
      args: { ids: ["square"], dx: 100, dy: -15 },
    });
    await move.finish({ state: "completed", ids: ["square"] });
    call("board_move", "move-retry", { dy: -15, dx: 100, ids: ["square"] });
    call("board_control", "control", {
      control: "test-switch",
      version: "p4",
      action: "set",
      value: true,
    });
    await waitFor(() =>
      expect(transcript.mock.lastCall![2].command).toMatchObject({
        name: "ui.interact",
      }),
    );
    await transcript.mock.lastCall![2].finish({
      state: "completed",
      data: { version: "p5" },
    });
    expect(transcript.mock.calls.filter(([, final]) => final)).toHaveLength(3);
    expect(
      events()
        .flatMap((e) => e.items || [])
        .map((item) => item.call_id),
    ).toEqual(["select", "move", "move-retry", "control"]);
    expect(JSON.parse(events().at(-1)?.items[0].content[0].text)).toMatchObject(
      { data: { version: "p5" } },
    );
  } finally {
    await handle.cancel();
    stop.forEach((unsubscribe) => unsubscribe());
  }
});

it("prioritizes a final clear shortcut over an early delegation and accepts a correction without starting another planner", async () => {
  const updateTask = vi
    .fn()
    .mockResolvedValue({ state: "running", taskIds: ["lesson"] });
  const handle = await startDuplexSpeech({
    ...view(),
    updateTask,
    shortcut: (text) =>
      text === "清空白板" ? { name: "canvas.clear" } : undefined,
  });
  try {
    const transcript = vi.fn();
    await handle.listen(transcript, vi.fn());
    emit({ type: "input_audio_buffer.speech_started", question_id: "clear" });
    emit({
      type: "response.function_call_arguments.done",
      question_id: "clear",
      name: "read_agent_turn",
      call_id: "delegated",
      arguments: JSON.stringify({ user_text: "清空白板" }),
    });
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      question_id: "clear",
      transcript: "清空白板",
    });
    const turn = transcript.mock.lastCall![2] as DuplexTurn;
    expect(turn.command).toEqual({ name: "canvas.clear" });
    await turn.finish({ state: "completed" });
    const correction = {
      type: "response.function_call_arguments.done",
      name: "update_agent_task",
      call_id: "correct",
      arguments: JSON.stringify({ task_id: "lesson", prompt: "只讲第二页" }),
    };
    emit(correction);
    emit(correction);
    await waitFor(() => expect(updateTask).toHaveBeenCalledTimes(1));
    expect(updateTask.mock.calls[0].slice(0, 2)).toEqual([
      "lesson",
      "只讲第二页",
    ]);
    expect(transcript.mock.calls.filter(([, final]) => final)).toHaveLength(1);
    expect(mocks.engine.stopMicrophone).not.toHaveBeenCalled();
  } finally {
    await handle.cancel();
  }
});

it("accepts the duplex string boolean for the actual function pen", async () => {
  const unregister = classroomCommands.register(
    "math.plot",
    "Plot functions",
    () => {},
  );
  const handle = await startDuplexSpeech(view());
  try {
    const transcript = vi.fn();
    await handle.listen(transcript, vi.fn());
    emit({ type: "input_audio_buffer.speech_started", question_id: "plot" });
    emit({
      type: "conversation.item.input_audio_transcription.completed",
      question_id: "plot",
      transcript: "Write y=x with the function pen",
    });
    emit({
      type: "response.function_call_arguments.done",
      items: [
        {
          name: "board_plot",
          call_id: "plot-1",
          arguments: JSON.stringify({
            expression: "x",
            useFunctionPen: "True",
          }),
        },
      ],
    });
    expect(transcript.mock.lastCall?.[2].command).toEqual({
      name: "math.plot",
      args: { expression: "x", useFunctionPen: true },
    });
  } finally {
    unregister();
    await handle.cancel();
  }
});

it("preserves literal labels while decoding pen colors and typed paths", () => {
  expect(
    decodeVoiceArguments("canvas.ink", {
      color: "red",
      strokes: "[[1,2],[3,4]]",
      text: "True",
    }),
  ).toEqual({
    color: "#ff0000",
    strokes: [
      [1, 2],
      [3, 4],
    ],
    text: "True",
  });
  expect(decodeVoiceArguments("ui.interact", { value: "[100]" })).toEqual({
    value: "[100]",
  });
});
