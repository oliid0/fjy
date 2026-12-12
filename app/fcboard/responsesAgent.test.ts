import * as transport from "./aiTransport";
import { registerCanvasCommands } from "./canvasCommands";
import { classroomCommands } from "./commands";
import { agentResponsesEndpoint, runResponsesAgent } from "./responsesAgent";
import { defaults } from "./settings";
import { sceneAPI } from "./test/scene";

const call = (
  id: string,
  name = "board_draw",
  args: unknown = {
    strokes: [
      [
        [400, 300],
        [430, 280],
        [460, 300],
      ],
    ],
  },
) => ({
  type: "function_call",
  name,
  call_id: id,
  arguments: JSON.stringify(args),
});
const done = {
  type: "message",
  content: [{ type: "output_text", text: "已完成真实板书。" }],
};
const response = (id: string, output: unknown[]) => ({
  status: 200,
  stream: false,
  data: JSON.stringify({ id, status: "completed", output }),
});
const options = (signal = new AbortController().signal) => ({
  endpoint: "https://ark.cn-beijing.volces.com/api/v3/responses",
  messages: [{ role: "user" as const, content: "用笔画出来并完成任务" }],
  settings: { ...defaults, apiKey: "test-key", model: "configured-model" },
  signal,
  current: () => !signal.aborted,
  allowed: (name: string) => name.startsWith("canvas."),
});
afterEach(() => vi.restoreAllMocks());

it("launches independent response tasks together and shares duplicate receipts", async () => {
  const pending = new Map<string, (value: unknown) => void>();
  const stop = classroomCommands.register(
    "agent.start",
    "Start a task",
    ({ prompt }) =>
      new Promise((resolve) => pending.set(String(prompt), resolve)),
  );
  const first = call("first", "board_task", {
    prompt: "Research the definition",
  });
  const second = call("second", "board_task", {
    prompt: "Prepare an illustration",
  });
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("parallel", [first, second, { ...first, call_id: "duplicate" }]),
    )
    .mockResolvedValueOnce(response("done", [done]));
  const signal = new AbortController();
  const result = runResponsesAgent({
    ...options(signal.signal),
    allowed: (name) => name === "agent.start",
  });
  try {
    await vi.waitFor(() => expect(pending.size).toBe(2));
    pending.get("Prepare an illustration")?.({
      id: "task-2",
      state: "running",
    });
    pending.get("Research the definition")?.({
      id: "task-1",
      state: "running",
    });
    await result;
    expect(
      (post.mock.calls[1][2].input as { output: string }[]).map(
        ({ output }) => JSON.parse(output).result.id,
      ),
    ).toEqual(["task-1", "task-2", "task-1"]);
  } finally {
    signal.abort();
    for (const resolve of pending.values()) {
      resolve(undefined);
    }
    await result.catch(() => {});
    stop();
  }
});

it("continues native function calls using real call_id results and never replays an already committed call", async () => {
  const api = sceneAPI();
  const stop = registerCanvasCommands(api);
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(response("response-1", [call("draw-1")]))
    .mockResolvedValueOnce(
      response("response-2", [
        call("draw-1"),
        call("draw-2"),
        call("draw-3", "board_draw", {
          strokes: [
            [
              [500, 300],
              [530, 280],
              [560, 300],
            ],
          ],
        }),
      ]),
    )
    .mockResolvedValueOnce(response("response-3", [done]));
  try {
    const result = await runResponsesAgent(options());
    expect(result.summary).toContain("真实板书");
    expect(
      api.getSceneElements().filter((element) => element.type === "freedraw"),
    ).toHaveLength(2);
    const continuation = post.mock.calls[1][2];
    expect(continuation).toMatchObject({
      previous_response_id: "response-1",
      store: true,
    });
    expect(continuation.input).toEqual([
      expect.objectContaining({
        type: "function_call_output",
        call_id: "draw-1",
      }),
    ]);
    expect(
      JSON.parse((continuation.input as { output: string }[])[0].output),
    ).toMatchObject({ ok: true });
    expect(post.mock.calls[2][2]).toMatchObject({
      previous_response_id: "response-2",
    });
    expect(post.mock.calls[0][2]).toMatchObject({
      model: "configured-model",
      stream: true,
    });
    expect(
      (post.mock.calls[0][2].tools as { strict: boolean }[]).every(
        (tool) => tool.strict === false,
      ),
    ).toBe(true);
  } finally {
    stop();
  }
});

it("draws two explicitly requested triangles in separate spaces and reuses the second receipt on retry", async () => {
  const api = sceneAPI();
  const stop = registerCanvasCommands(api);
  const strokes = [
    [
      [400, 300],
      [430, 260],
      [460, 300],
      [400, 300],
    ],
  ];
  vi.spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("drawing", [
        call("first", "board_draw", { strokes }),
        call("second", "board_draw", { strokes, occurrence: 2 }),
        call("retry", "board_draw", { strokes, occurrence: 2 }),
      ]),
    )
    .mockResolvedValueOnce(response("complete", [done]));
  try {
    await runResponsesAgent({ ...options(), userRequest: "画两个三角形" });
    const shapes = api
      .getSceneElements()
      .filter((element) => element.type === "freedraw");
    expect(shapes).toHaveLength(2);
    const [a, b] = shapes;
    expect(
      a.x + a.width <= b.x ||
        b.x + b.width <= a.x ||
        a.y + a.height <= b.y ||
        b.y + b.height <= a.y,
    ).toBe(true);
  } finally {
    stop();
  }
});

it("returns actual tool errors to the model and keeps running until the corrected operation succeeds", async () => {
  const api = sceneAPI();
  const stop = registerCanvasCommands(api);
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("failed-operation", [
        call("bad", "board_command", {
          name: "canvas.ink",
          args: { strokes: [] },
        }),
      ]),
    )
    .mockImplementationOnce(async (_url, _key, body) => {
      expect(
        JSON.parse((body.input as { output: string }[])[0].output),
      ).toMatchObject({ ok: false });
      return response("corrected", [
        call("correct", "board_command", {
          name: "canvas.ink",
          args: {
            strokes: [
              [
                [10, 20],
                [30, 40],
              ],
            ],
          },
        }),
      ]);
    })
    .mockResolvedValueOnce(response("complete", [done]));
  try {
    await runResponsesAgent(options());
    expect(post).toHaveBeenCalledTimes(3);
    expect(
      api.getSceneElements().filter((element) => element.type === "freedraw"),
    ).toHaveLength(1);
  } finally {
    stop();
  }
});

it("commits each complete tool call before the response ends and consumes its receipt once", async () => {
  const write = vi.fn(() => ({ inserted: true }));
  const stop = classroomCommands.register(
    "canvas.ink",
    "Write real ink",
    write,
  );
  const tool = call("streamed");
  let finish!: () => void;
  const post = vi
    .spyOn(transport, "postAI")
    .mockImplementationOnce(async (_url, _key, _body, _signal, chunk) => {
      const event = (value: object) =>
        chunk(`data: ${JSON.stringify(value)}\r\n\r\n`);
      event({
        type: "response.output_item.added",
        output_index: 0,
        item: { ...tool, arguments: "" },
      });
      event({
        type: "response.function_call_arguments.delta",
        output_index: 0,
        delta: tool.arguments.slice(0, 12),
      });
      await Promise.resolve();
      expect(write).not.toHaveBeenCalled();
      event({
        type: "response.function_call_arguments.done",
        output_index: 0,
        arguments: tool.arguments,
      });
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      event({ type: "response.output_item.done", output_index: 0, item: tool });
      event({
        type: "response.completed",
        response: { id: "stream-result", status: "completed", output: [tool] },
      });
      return { status: 200, stream: true, data: "" };
    })
    .mockResolvedValueOnce(response("final", [done]));
  try {
    const pending = runResponsesAgent(options());
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(post).toHaveBeenCalledTimes(1);
    finish();
    await expect(pending).resolves.toMatchObject({
      summary: "已完成真实板书。",
    });
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    finish?.();
    stop();
  }
});

it("streams answer captions through the same transport and clears preamble when a function call arrives", async () => {
  const caption = vi.fn();
  const ink = vi.fn(() => ({ ids: ["stroke"] }));
  const stop = classroomCommands.register("canvas.ink", "Write ink", ink);
  let step = 0;
  vi.spyOn(transport, "postAI").mockImplementation(
    async (_url, _key, _body, _signal, chunk) => {
      const event = (packet: object) =>
        chunk(`data: ${JSON.stringify(packet)}\n\n`);
      if (++step === 1) {
        event({ type: "response.output_text.delta", delta: "正在处理" });
        expect(caption).toHaveBeenLastCalledWith("正在处理");
        const tool = call("ink");
        event({
          type: "response.output_item.added",
          output_index: 1,
          item: tool,
        });
        expect(caption).toHaveBeenLastCalledWith("");
        event({ type: "response.output_text.delta", delta: "尚未核验的输出" });
        event({
          type: "response.output_item.done",
          output_index: 1,
          item: tool,
        });
        expect(ink).not.toHaveBeenCalled();
        event({
          type: "response.completed",
          response: { id: "tool-turn", status: "completed" },
        });
      } else {
        expect(ink).toHaveBeenCalledTimes(1);
        event({ type: "response.output_text.delta", delta: "已完成" });
        event({ type: "response.output_text.delta", delta: "真实板书。" });
        expect(caption).toHaveBeenLastCalledWith("已完成真实板书。");
        event({
          type: "response.completed",
          response: { id: "spoken", status: "completed", output: [done] },
        });
      }
      return { status: 200, stream: true, data: "" };
    },
  );
  try {
    await expect(
      runResponsesAgent({ ...options(), onTextPreview: caption }),
    ).resolves.toMatchObject({ summary: "已完成真实板书。" });
    expect(caption.mock.calls.flat()).toEqual([
      "正在处理",
      "",
      "已完成",
      "已完成真实板书。",
    ]);
  } finally {
    stop();
  }
});

it("keeps a failed move unresolved when a different board_command mutation succeeds", async () => {
  const api = sceneAPI();
  const stop = registerCanvasCommands(api);
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("bad-move", [
        call("move", "board_command", {
          name: "canvas.move",
          args: { ids: ["missing"], dx: 10, dy: 0 },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      response("other-action", [
        call("draw", "board_command", {
          name: "canvas.ink",
          args: {
            strokes: [
              [
                [10, 20],
                [30, 40],
              ],
            ],
          },
        }),
      ]),
    )
    .mockResolvedValue(response("unverified", [done]));
  try {
    await expect(runResponsesAgent(options())).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(4);
    expect(
      api.getSceneElements().filter((element) => element.type === "freedraw"),
    ).toHaveLength(1);
  } finally {
    stop();
  }
});

it("can repeat real inspections but cannot complete a writing task with reads alone", async () => {
  const read = vi.fn(() => ({ answer: "2" }));
  const stop = classroomCommands.register(
    "math.evaluate",
    "Compute without changing the board",
    read,
  );
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("read-one", [
        call("read-one", "board_command", {
          name: "math.evaluate",
          args: { expression: "1+1" },
        }),
      ]),
    )
    .mockResolvedValueOnce(
      response("read-two", [
        call("read-two", "board_command", {
          name: "math.evaluate",
          args: { expression: "1+1" },
        }),
      ]),
    )
    .mockResolvedValue(response("no-work", [done]));
  try {
    await expect(
      runResponsesAgent({ ...options(), allowed: () => true }),
    ).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(4);
  } finally {
    stop();
  }
});

it("honors a cancelled real control without claiming success or opening it again", async () => {
  const open = vi.fn(() => ({ cancelled: true }));
  const stop = classroomCommands.register(
    "board.open",
    "Choose a board file",
    open,
  );
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("picker", [
        call("open", "board_command", { name: "board.open" }),
      ]),
    )
    .mockResolvedValue(response("wrong-completion", [done]));
  try {
    await expect(
      runResponsesAgent({ ...options(), allowed: () => true }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(open).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it("does not commit a truncated stream or report textual plans as completed work", async () => {
  const write = vi.fn();
  const stop = classroomCommands.register("canvas.ink", "Write", write);
  const post = vi
    .spyOn(transport, "postAI")
    .mockImplementationOnce(async (_url, _key, _body, _signal, chunk) => {
      chunk(
        `data: ${JSON.stringify({
          type: "response.output_item.added",
          output_index: 0,
          item: { ...call("incomplete"), arguments: '{"strokes":' },
        })}\n\n`,
      );
      return { status: 200, stream: true, data: "" };
    });
  try {
    await expect(runResponsesAgent(options())).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    post.mockResolvedValue(response("empty", [done]));
    await expect(runResponsesAgent(options())).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it("sends a new observed courseware image to the next turn and rejects internal commands through the public tool", async () => {
  const snapshot = classroomCommands.register(
    "canvas.snapshot",
    "@internal",
    () => ({
      name: "力学.pptx",
      page: 2,
      image: "data:image/png;base64,current-page",
      text: "F=ma",
    }),
  );
  const write = classroomCommands.register("canvas.ink", "Write", () => ({
    inserted: true,
  }));
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("observe", [call("look", "observe_visible_board", {})]),
    )
    .mockResolvedValueOnce(response("write", [call("draw")]))
    .mockResolvedValueOnce(response("finish", [done]));
  try {
    await runResponsesAgent(options());
    expect(post.mock.calls[1][2].input).toEqual([
      expect.objectContaining({
        type: "function_call_output",
        call_id: "look",
      }),
      {
        role: "user",
        content: [
          expect.anything(),
          {
            type: "input_image",
            image_url: "data:image/png;base64,current-page",
          },
        ],
      },
    ]);
    const tool = (
      post.mock.calls[0][2].tools as {
        name: string;
        parameters: { properties: { name?: { enum: string[] } } };
      }[]
    ).find((item) => item.name === "board_command");
    expect(tool?.parameters.properties.name?.enum).not.toContain(
      "canvas.snapshot",
    );
  } finally {
    snapshot();
    write();
  }
});

it("normalizes Ark, OpenAI and custom gateways to Responses", () => {
  expect(agentResponsesEndpoint(defaults.endpoint)).toBe(
    "https://ark.cn-beijing.volces.com/api/v3/responses",
  );
  expect(agentResponsesEndpoint("https://api.openai.com/v1/responses")).toBe(
    "https://api.openai.com/v1/responses",
  );
  expect(
    agentResponsesEndpoint("https://example.com/v1/chat/completions"),
  ).toBe("https://example.com/v1/responses");
  expect(agentResponsesEndpoint("https://example.com/v1/responses/")).toBe(
    "https://example.com/v1/responses",
  );
});

it("refreshes newly registered component tools after opening their interface", async () => {
  let release = () => {};
  let edited = false;
  const stop = classroomCommands.register("canvas.open", "Open editor", () => {
    release = classroomCommands.register(
      "canvas.edit",
      "Edit current content; args.value is required",
      (args) => {
        edited = args.value === "real value";
        return { edited };
      },
    );
    return { opened: true };
  });
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("open", [
        call("open", "board_command", { name: "canvas.open" }),
      ]),
    )
    .mockResolvedValueOnce(
      response("edit", [
        call("edit", "board_command", {
          name: "canvas.edit",
          args: { value: "real value" },
        }),
      ]),
    )
    .mockResolvedValueOnce(response("complete", [done]));
  try {
    await runResponsesAgent(options());
    expect(edited).toBe(true);
    const tool = (
      post.mock.calls[1][2].tools as {
        name: string;
        parameters: { properties: { name?: { enum: string[] } } };
      }[]
    ).find((item) => item.name === "board_command");
    expect(tool?.parameters.properties.name?.enum).toContain("canvas.edit");
    expect(JSON.stringify(post.mock.calls[1][2].input)).toContain(
      "args.value is required",
    );
  } finally {
    release();
    stop();
  }
});

it("keeps committed work and discards late calls after the task is cancelled", async () => {
  const api = sceneAPI();
  const stop = registerCanvasCommands(api);
  const controller = new AbortController();
  let finish!: (value: ReturnType<typeof response>) => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  vi.spyOn(transport, "postAI")
    .mockResolvedValueOnce(response("written", [call("first")]))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
          entered();
        }),
    );
  try {
    const task = runResponsesAgent(options(controller.signal));
    await waiting;
    controller.abort();
    finish(response("late", [call("second")]));
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    expect(
      api.getSceneElements().filter((element) => element.type === "freedraw"),
    ).toHaveLength(1);
  } finally {
    stop();
  }
});

it("rejects normalized ink from an outdated viewport and uses the next observed one", async () => {
  const api = sceneAPI();
  const state = api.getAppState();
  let scrollX = 0;
  api.getAppState = () => ({ ...state, scrollX });
  const stop = registerCanvasCommands(api);
  const draw = (id: string) =>
    call(id, "board_draw", {
      coordinateSpace: "viewport",
      strokes: [
        [500, 300],
        [600, 300],
      ],
    });
  const post = vi
    .spyOn(transport, "postAI")
    .mockImplementationOnce(async () => {
      scrollX = 120;
      return response("before-scroll", [draw("old-location")]);
    })
    .mockResolvedValueOnce(response("current-view", [draw("current-location")]))
    .mockResolvedValueOnce(response("done", [done]));
  try {
    await runResponsesAgent(options());
    const replay = post.mock.calls[1][2].input as { output: string }[];
    expect(JSON.parse(replay[0].output)).toMatchObject({ ok: false });
    expect(
      api.getSceneElements().filter((element) => element.type === "freedraw"),
    ).toHaveLength(1);
  } finally {
    stop();
  }
});

it("executes a real start-stop-start lifecycle instead of reusing an obsolete successful tool result", async () => {
  let recording = false;
  const start = vi.fn(() => {
    recording = true;
    return { recording };
  });
  const stop = vi.fn(() => {
    recording = false;
    return { recording };
  });
  const releases = [
    classroomCommands.register("record.start", "Start recording", start),
    classroomCommands.register("record.stop", "Stop recording", stop),
  ];
  vi.spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("started", [
        call("start-first", "board_command", { name: "record.start" }),
      ]),
    )
    .mockResolvedValueOnce(
      response("stopped", [
        call("stop", "board_command", { name: "record.stop" }),
      ]),
    )
    .mockResolvedValueOnce(
      response("started-again", [
        call("start-again", "board_command", { name: "record.start" }),
      ]),
    )
    .mockResolvedValueOnce(response("done", [done]));
  try {
    await runResponsesAgent({
      ...options(),
      allowed: (name) => name.startsWith("record."),
    });
    expect(start).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(recording).toBe(true);
  } finally {
    releases.forEach((release) => release());
  }
});

it("streams voice_answer function text before its completed response without executing partial board commands", async () => {
  const caption = vi.fn();
  let finish!: () => void;
  const answer = call("answer", "voice_answer", { text: "已经画好了。" });
  vi.spyOn(transport, "postAI").mockImplementation(
    async (_url, _key, _body, _signal, chunk) => {
      const emit = (event: unknown) =>
        chunk(`data: ${JSON.stringify(event)}\n\n`);
      emit({
        type: "response.output_item.added",
        output_index: 0,
        item: { ...answer, arguments: "" },
      });
      emit({
        type: "response.function_call_arguments.delta",
        output_index: 0,
        delta: '{"text":"已经',
      });
      expect(caption).toHaveBeenLastCalledWith("已经");
      emit({
        type: "response.function_call_arguments.delta",
        output_index: 0,
        delta: '画好了。"}',
      });
      expect(caption).toHaveBeenLastCalledWith("已经画好了。");
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      emit({
        type: "response.output_item.done",
        output_index: 0,
        item: answer,
      });
      emit({
        type: "response.completed",
        response: { id: "spoken", status: "completed", output: [answer] },
      });
      return { status: 200, stream: true, data: "" };
    },
  );
  const pending = runResponsesAgent({
    ...options(),
    answerTool: true,
    requireMutation: false,
    onTextPreview: caption,
  });
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect(caption).toHaveBeenLastCalledWith("已经画好了。");
  finish();
  await expect(pending).resolves.toMatchObject({ summary: "已经画好了。" });
  expect(caption).toHaveBeenLastCalledWith("已经画好了。");
});

it.each([
  {
    request: "画两个三角形并点一下工具箱",
    sequence: [
      [1, 2],
      [1, 1],
    ],
    dispatched: [1],
  },
  {
    request: "点两次工具箱",
    sequence: [
      [1, 2],
      [2, 1],
      [1, 1],
    ],
    dispatched: [2],
  },
  {
    request: "double-click the toolbox",
    sequence: [
      [1, 1],
      [2, 1],
      [1, 2],
    ],
    dispatched: [1, 1],
  },
])(
  "dispatches only the requested physical clicks for $request despite overlapping retries",
  async ({ request, sequence, dispatched }) => {
    const taps: number[] = [];
    const stop = classroomCommands.register(
      "ui.screen.touch",
      "Touch a control",
      (args) => {
        taps.push(Number(args.taps ?? 1));
        return { dispatched: true };
      },
    );
    vi.spyOn(transport, "postAI")
      .mockResolvedValueOnce(
        response(
          "gestures",
          sequence.map(([occurrence, count], index) =>
            call(String(index), "board_command", {
              name: "ui.screen.touch",
              occurrence,
              args: {
                frameId: String(index),
                paths: [[[500, 500]]],
                ...(index ? { durationMs: 48 } : {}),
                ...(count === 2 || index ? { taps: count } : {}),
              },
            }),
          ),
        ),
      )
      .mockResolvedValueOnce(response("done", [done]));
    try {
      await runResponsesAgent({
        ...options(),
        userRequest: request,
        allowed: (name) => name === "ui.screen.touch",
      });
      expect(taps).toEqual(dispatched);
    } finally {
      stop();
    }
  },
);

it.each(["dialog", "external"])(
  "grounds native touch on the observed %s frame and sends the changed screen back as an image",
  async (window) => {
    const before = {
      frameId: "before-touch",
      width: 1024,
      height: 768,
      window,
      image: "data:image/jpeg;base64,YQ==",
    };
    const after = {
      ...before,
      frameId: "after-touch",
      image: "data:image/jpeg;base64,Yg==",
    };
    const inspect = vi
      .fn()
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(after);
    const scope = window === "external" ? { scope: "external" } : {};
    const receipt = { dispatched: 2, frameId: before.frameId, ...scope };
    const touch = vi.fn(() => receipt);
    const stopInspect = classroomCommands.register(
      "ui.screen.inspect",
      "Observe actual app pixels",
      inspect,
    );
    const stopTouch = classroomCommands.register(
      "ui.screen.touch",
      "Dispatch the real touch",
      touch,
    );
    const visibleImage = (image: string) =>
      expect.objectContaining({
        role: "user",
        content: expect.arrayContaining([
          { type: "input_image", image_url: image },
        ]),
      });
    const post = vi
      .spyOn(transport, "postAI")
      .mockResolvedValueOnce(
        response("visual-1", [
          call("screen", "board_command", {
            name: "ui.screen.inspect",
            ...(window === "external" ? { args: scope } : {}),
          }),
        ]),
      )
      .mockResolvedValueOnce(
        response("visual-2", [
          call("gesture", "board_command", {
            name: "ui.screen.touch",
            args: { frameId: before.frameId, paths: [[[581, 460]]] },
          }),
        ]),
      )
      .mockResolvedValueOnce(response("visual-3", [done]));
    try {
      await runResponsesAgent({
        ...options(),
        allowed: (name) => name.startsWith("ui.screen."),
      });
      expect(inspect).toHaveBeenCalledTimes(2);
      expect(inspect).toHaveBeenLastCalledWith(scope);
      expect(touch).toHaveBeenCalledWith({
        frameId: before.frameId,
        paths: [[[581, 460]]],
      });
      const inspectInput = post.mock.calls[1][2].input as { output: string }[];
      expect(JSON.parse(inspectInput[0].output)).toEqual({
        ok: true,
        result: {
          frameId: before.frameId,
          width: 1024,
          height: 768,
          window,
        },
      });
      expect(inspectInput[1]).toEqual(visibleImage(before.image));
      const touchInput = post.mock.calls[2][2].input as { output: string }[];
      expect(JSON.parse(touchInput[0].output)).toEqual({
        ok: true,
        result: {
          dispatched: receipt,
          observation: {
            frameId: after.frameId,
            width: 1024,
            height: 768,
            window,
          },
        },
      });
      expect(touchInput[1]).toEqual(visibleImage(after.image));
    } finally {
      stopTouch();
      stopInspect();
    }
  },
);

it("dispatches a ready independent streaming task while a sibling still receives its arguments", async () => {
  const started: string[] = [];
  const stop = classroomCommands.register(
    "agent.start",
    "Start",
    ({ prompt }) => {
      started.push(String(prompt));
      return { state: "running", id: String(prompt) };
    },
  );
  const siblings = [
    call("a", "board_task", { prompt: "research" }),
    call("b", "board_task", { prompt: "illustrate" }),
  ];
  vi.spyOn(transport, "postAI")
    .mockImplementationOnce(async (_url, _key, _body, _signal, chunk) => {
      const emit = (event: object) =>
        chunk(`data: ${JSON.stringify(event)}\n\n`);
      siblings.forEach((item, output_index) =>
        emit({
          type: "response.output_item.added",
          output_index,
          item: { ...item, arguments: "" },
        }),
      );
      emit({
        type: "response.function_call_arguments.done",
        output_index: 1,
        arguments: siblings[1].arguments,
      });
      await vi.waitFor(() => expect(started).toEqual(["illustrate"]));
      emit({
        type: "response.function_call_arguments.done",
        output_index: 0,
        arguments: siblings[0].arguments,
      });
      emit({
        type: "response.completed",
        response: { id: "both", status: "completed", output: siblings },
      });
      return { status: 200, stream: true, data: "" };
    })
    .mockResolvedValueOnce(response("done", [done]));
  try {
    await runResponsesAgent({
      ...options(),
      allowed: (name) => name === "agent.start",
    });
    expect(started).toEqual(["illustrate", "research"]);
  } finally {
    stop();
  }
});
