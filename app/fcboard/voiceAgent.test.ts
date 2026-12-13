import { t } from "@fcboard/fcboard/i18n";

import { installResponsesModelFixture } from "./test/responsesModel";

import * as ai from "./ai";
import * as transport from "./aiTransport";
import { classroomCommands } from "./commands";
import { defaults, saveSettings } from "./settings";
import { registerBoardAgents } from "./boardAgents";
import { runVoiceAgent } from "./voiceAgent";
import { registerCanvasCommands } from "./canvasCommands";
import { sceneAPI } from "./test/scene";

beforeEach(() => installResponsesModelFixture());

beforeEach(() =>
  saveSettings(
    {
      ...defaults,
      apiKey: "configured",
      endpoint: "https://example.com/v1/responses",
    },
    false,
  ),
);
afterEach(() => vi.restoreAllMocks());

it.each(["讲解一下概念", "Can you clarify this?", "换一种方式说说"])(
  "lets the model answer %s without any board task",
  async (text) => {
    vi.spyOn(ai, "chat").mockResolvedValue(
      JSON.stringify({ action: "text", text: "直接解释" }),
    );
    const task = vi.fn();
    const release = classroomCommands.register("agent.start", "Start", task);
    try {
      expect(await runVoiceAgent(text, [], new AbortController().signal)).toBe(
        "直接解释",
      );
      expect(task).not.toHaveBeenCalled();
    } finally {
      release();
    }
  },
);

it("discovers a new real public command without adding a keyword route or role whitelist", async () => {
  const change = vi.fn().mockReturnValue({ mode: "orbit" });
  const release = classroomCommands.register(
    "experiment.change",
    "Set args.mode on the actual experiment",
    change,
  );
  const model = vi
    .spyOn(ai, "chat")
    .mockResolvedValueOnce(
      JSON.stringify({
        action: "commands",
        commands: [{ name: "experiment.change", args: { mode: "orbit" } }],
      }),
    )
    .mockResolvedValueOnce(JSON.stringify({ action: "done" }));
  try {
    expect(
      await runVoiceAgent(
        "换到这个实验的下一种状态",
        [],
        new AbortController().signal,
      ),
    ).toBeUndefined();
    expect(model.mock.calls[0][0][0].content).toContain("experiment.change");
    expect(change).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "orbit" }),
    );
  } finally {
    release();
  }
});

it("accepts a natural Ark Responses answer without forcing a fake board mutation", async () => {
  saveSettings(
    {
      ...defaults,
      apiKey: "configured",
      endpoint: "https://ark.cn-beijing.volces.com/api/v3/responses",
    },
    false,
  );
  vi.spyOn(transport, "postAI").mockResolvedValue({
    status: 200,
    stream: false,
    data: JSON.stringify({
      id: "natural",
      status: "completed",
      output: [
        {
          type: "function_call",
          name: "voice_answer",
          call_id: "answer",
          arguments: JSON.stringify({ text: "自然回答" }),
        },
      ],
    }),
  });
  expect(
    await runVoiceAgent("为什么会这样", [], new AbortController().signal),
  ).toBe("自然回答");
});

it.each(["resources.generate", "research.search"])(
  "continues natural conversation while %s runs, and preserves an unrecovered failure",
  async (commandName) => {
    const agents = registerBoardAgents();
    let reject!: (error: Error) => void;
    const release = classroomCommands.register(
      commandName,
      "Execute the requested model/provider work",
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    const response = (id: string, output: unknown[]) => ({
      status: 200,
      stream: false,
      data: JSON.stringify({ id, status: "completed", output }),
    });
    const message = (text: string) => ({
      type: "message",
      content: [{ type: "output_text", text }],
    });
    vi.spyOn(transport, "postAI").mockImplementation(
      async (_url, _key, body) => {
        if (body.previous_response_id === "planned") {
          return response("speaking", [message("先解释当前概念")]);
        }
        const input = JSON.stringify(body.input);
        if (
          input.includes(
            "Continue the original goal from the failed operation",
          ) ||
          body.previous_response_id === "repair"
        ) {
          return response("repair", []);
        }
        if (input.includes("继续解释")) {
          return response("continue", [message("继续回答")]);
        }
        return response("planned", [
          {
            type: "function_call",
            name: "board_command",
            call_id: "generate",
            arguments: JSON.stringify({
              name: commandName,
              args: { prompt: "按当前目标生成实验" },
            }),
          },
        ]);
      },
    );
    const tasks = () =>
      classroomCommands.read("agents") as { state: string; error?: string }[];
    try {
      expect(
        await runVoiceAgent("请结合板书演示", [], new AbortController().signal),
      ).toBe("先解释当前概念");
      expect(tasks()[0].state).toBe("running");
      expect(
        await runVoiceAgent("继续解释", [], new AbortController().signal),
      ).toBe("继续回答");
      expect(tasks()[0].state).toBe("running");
      reject(new Error("generation unavailable"));
      await vi.waitFor(() =>
        expect(tasks()[0]).toMatchObject({
          state: "failed",
          error: "generation unavailable",
        }),
      );
    } finally {
      release();
      agents();
    }
  },
);

it.each(["chat", "responses"])(
  "preserves independent %s work when a spoken reply is interrupted, cancelling it only with its session owner",
  async (provider) => {
    saveSettings(
      {
        ...defaults,
        apiKey: "configured",
        endpoint:
          provider === "responses"
            ? defaults.endpoint
            : "https://example.com/v1/responses",
      },
      false,
    );
    const agents = registerBoardAgents();
    const turn = new AbortController();
    const session = new AbortController();
    let taskSignal!: AbortSignal;
    const release = classroomCommands.register(
      "experiment.generate",
      "Generate a real experiment",
      (args) => {
        taskSignal = args.signal as AbortSignal;
        return new Promise<void>(() => {});
      },
    );
    const command = { name: "experiment.generate", args: {} };
    let reply!: () => void;
    if (provider === "chat") {
      vi.spyOn(ai, "chat")
        .mockResolvedValueOnce(
          JSON.stringify({ action: "commands", commands: [command] }),
        )
        .mockImplementationOnce(
          () =>
            new Promise<string>((resolve) => {
              reply = () =>
                resolve(JSON.stringify({ action: "text", text: "继续对话" }));
            }),
        );
    } else {
      vi.spyOn(transport, "postAI")
        .mockResolvedValueOnce({
          status: 200,
          stream: false,
          data: JSON.stringify({
            id: "start",
            status: "completed",
            output: [
              {
                type: "function_call",
                name: "board_command",
                call_id: "generate",
                arguments: JSON.stringify(command),
              },
            ],
          }),
        })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              reply = () =>
                resolve({
                  status: 200,
                  stream: false,
                  data: JSON.stringify({
                    id: "reply",
                    status: "completed",
                    output: [],
                  }),
                });
            }),
        );
    }
    try {
      const pending = runVoiceAgent(
        "结合白板演示",
        [],
        turn.signal,
        session.signal,
      );
      const result = pending.catch((failure) => failure);
      await vi.waitFor(() => expect(reply).toBeDefined());
      turn.abort();
      reply();
      expect(await result).toMatchObject({ name: "AbortError" });
      expect(taskSignal.aborted).toBe(false);
      expect(
        (classroomCommands.read("agents") as { state: string }[])[0].state,
      ).toBe("running");
      session.abort();
      await vi.waitFor(() =>
        expect(
          (classroomCommands.read("agents") as { state: string }[])[0].state,
        ).toBe("cancelled"),
      );
      expect(taskSignal.aborted).toBe(true);
    } finally {
      reply?.();
      session.abort();
      release();
      agents();
    }
  },
);

it.each(["cloud", "local"] as const)(
  "grounds a %s spoken board question in the current courseware image",
  async (speech) => {
    saveSettings(
      {
        ...defaults,
        speech,
        apiKey: "configured",
        ocrModel: "configured-vision",
      },
      false,
    );
    const visible = vi.fn().mockResolvedValue({
      name: "physics.pptx",
      page: 2,
      text: "F=ma",
      image: "data:image/jpeg;base64,current-window",
    });
    const release = classroomCommands.register(
      "canvas.snapshot",
      "@internal",
      visible,
    );
    const post = vi
      .spyOn(transport, "postAI")
      .mockResolvedValueOnce({
        status: 200,
        stream: false,
        data: JSON.stringify({
          id: "view",
          status: "completed",
          output: [
            {
              type: "function_call",
              name: "observe_visible_board",
              call_id: "observe",
              arguments: "{}",
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        status: 200,
        stream: false,
        data: JSON.stringify({
          id: "observed",
          status: "completed",
          output: [
            {
              type: "function_call",
              name: "voice_answer",
              call_id: "answer",
              arguments: JSON.stringify({ text: "力等于质量乘以加速度。" }),
            },
          ],
        }),
      });
    try {
      expect(
        await runVoiceAgent(
          "能看到白板内容吗",
          [],
          new AbortController().signal,
        ),
      ).toBe("力等于质量乘以加速度。");
      expect(visible).toHaveBeenCalledWith(
        expect.objectContaining({
          screen: true,
          signal: expect.any(AbortSignal),
        }),
      );
      const initial = post.mock.calls[0][2];
      expect(initial.model).toBe("configured-vision");
      expect(JSON.stringify(initial.input)).not.toContain("input_image");
      const request = post.mock.calls[1][2];
      expect(JSON.stringify(request.input)).toContain(
        "data:image/jpeg;base64,current-window",
      );
      expect(JSON.stringify(request.input)).toContain("F=ma");
    } finally {
      release();
    }
  },
);

it("lets the model choose when to inspect the page it just opened", async () => {
  saveSettings({ ...defaults, apiKey: "configured", speech: "cloud" }, false);
  let page = 1;
  const capture = vi.fn(() => ({
    name: "lesson.pdf",
    page,
    text: page === 1 ? "旧页面" : "当前页面",
    image: `data:image/png;base64,page${page}`,
  }));
  const next = vi.fn((args: Record<string, unknown>) => {
    page++;
    classroomCommands.touch(args.signal as AbortSignal);
    return { page };
  });
  const release = [
    classroomCommands.register("canvas.snapshot", "@internal", capture),
    classroomCommands.register("document.next", "Next page", next),
    classroomCommands.context("document", () => ({ id: "lesson", page })),
  ];
  const respond = (id: string, name: string, args: object) => ({
    status: 200,
    stream: false,
    data: JSON.stringify({
      id,
      status: "completed",
      output: [
        {
          type: "function_call",
          name,
          call_id: id,
          arguments: JSON.stringify(args),
        },
      ],
    }),
  });
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      respond("go", "board_command", { name: "document.next" }),
    )
    .mockResolvedValueOnce(respond("see", "observe_visible_board", {}))
    .mockResolvedValueOnce(
      respond("answer", "voice_answer", { text: "第二页" }),
    );
  try {
    expect(
      await runVoiceAgent("翻页并解释新页面", [], new AbortController().signal),
    ).toBe("第二页");
    expect(JSON.stringify(post.mock.calls[1][2].input)).not.toContain(
      "input_image",
    );
    const after = JSON.stringify(post.mock.calls[2][2].input);
    expect(after).toContain("base64,page2");
    expect(after).toContain("当前页面");
    expect(capture).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  } finally {
    release.forEach((stop) => stop());
  }
});

it("completes a drawing and reads its structured state without making a screenshot", async () => {
  saveSettings(
    {
      ...defaults,
      endpoint: "https://example.com/v1/responses",
      speech: "cloud",
      apiKey: "configured",
    },
    false,
  );
  let state = "empty";
  const capture = vi.fn(() => ({ image: `data:image/png;base64,${state}` }));
  const release = [
    classroomCommands.context("canvas", () => ({ state })),
    classroomCommands.register("canvas.snapshot", "@internal", capture),
    classroomCommands.register("canvas.ink", "Draw ink", () => {
      state = "triangle";
      return { ids: ["shape"] };
    }),
    classroomCommands.register("canvas.inspect", "Inspect board", () => ({
      state,
    })),
  ];
  const model = vi
    .spyOn(ai, "chat")
    .mockResolvedValueOnce(
      JSON.stringify({
        action: "commands",
        commands: [{ name: "canvas.ink" }],
      }),
    )
    .mockResolvedValueOnce(
      JSON.stringify({
        action: "commands",
        commands: [{ name: "canvas.inspect" }],
      }),
    )
    .mockResolvedValueOnce(JSON.stringify({ action: "text", text: "三角形" }));
  try {
    expect(
      await runVoiceAgent("画完再看一下", [], new AbortController().signal),
    ).toBe("三角形");
    expect(capture).not.toHaveBeenCalled();
    expect(JSON.stringify(model.mock.calls[2][0])).toContain("triangle");
    expect(JSON.stringify(model.mock.calls[2][0].at(-1))).not.toContain(
      "base64,",
    );
  } finally {
    release.forEach((stop) => stop());
  }
});

it.each(["chat", "responses"])(
  "uses the real page boundary instead of the model's false completion in %s",
  async (provider) => {
    saveSettings(
      {
        ...defaults,
        apiKey: "configured",
        speech: "cloud",
        endpoint:
          provider === "responses"
            ? defaults.endpoint
            : "https://example.com/v1/responses",
      },
      false,
    );
    const receipt = vi.fn(() => ({
      changed: false,
      boundary: "last",
      active: "final",
    }));
    const stop = classroomCommands.register(
      "board.step",
      "Turn the board page",
      receipt,
    );
    const command = { name: "board.step", args: { direction: "next" } };
    const summary = "已经翻到下一页";
    if (provider === "chat") {
      vi.spyOn(ai, "chat")
        .mockResolvedValueOnce(
          JSON.stringify({ action: "commands", commands: [command] }),
        )
        .mockResolvedValue(JSON.stringify({ action: "text", text: summary }));
    } else {
      const reply = (id: string, output: unknown[]) => ({
        status: 200,
        stream: false,
        data: JSON.stringify({ id, status: "completed", output }),
      });
      vi.spyOn(transport, "postAI")
        .mockResolvedValueOnce(
          reply("turn", [
            {
              type: "function_call",
              name: "board_command",
              call_id: "turn",
              arguments: JSON.stringify(command),
            },
          ]),
        )
        .mockResolvedValue(
          reply("final", [
            {
              type: "function_call",
              name: "voice_answer",
              call_id: "answer",
              arguments: JSON.stringify({ text: summary }),
            },
          ]),
        );
    }
    try {
      await expect(
        runVoiceAgent("请翻到后面的白板", [], new AbortController().signal),
      ).rejects.toThrow(t("fcboard.last_page_reached"));
      expect(receipt).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  },
);

it("drops visual output if the user switches pages before a requested image arrives", async () => {
  saveSettings({ ...defaults, apiKey: "configured", speech: "cloud" }, false);
  let done!: () => void;
  let begin!: () => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const release = classroomCommands.register(
    "canvas.snapshot",
    "@internal",
    () =>
      new Promise((resolve) => {
        done = () => resolve({ image: "data:image/png;base64,old" });
        begin();
      }),
  );
  const post = vi.spyOn(transport, "postAI");
  try {
    const task = runVoiceAgent("解释这页", [], new AbortController().signal);
    const rejected = expect(task).rejects.toMatchObject({ name: "AbortError" });
    await started;
    classroomCommands.invalidate();
    done();
    await rejected;
    expect(post).not.toHaveBeenCalled();
  } finally {
    release();
  }
});

it("does not accept a cloud success message without a real call and continues to draw editable ink", async () => {
  saveSettings({ ...defaults, apiKey: "configured", speech: "cloud" }, false);
  const api = sceneAPI();
  const original = api.getSceneElements();
  const release = registerCanvasCommands(api);
  const response = (id: string, output: unknown[]) => ({
    status: 200,
    stream: false,
    data: JSON.stringify({ id, status: "completed", output }),
  });
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("empty-success", [
        {
          type: "message",
          content: [{ type: "output_text", text: "已经画好了" }],
        },
      ]),
    )
    .mockResolvedValueOnce(
      response("draw", [
        {
          type: "function_call",
          name: "board_draw",
          call_id: "triangle",
          arguments: JSON.stringify({
            strokes: [
              [
                [400, 300],
                [430, 250],
                [460, 300],
                [400, 300],
              ],
            ],
          }),
        },
      ]),
    )
    .mockResolvedValueOnce(
      response("done", [
        {
          type: "message",
          content: [{ type: "output_text", text: "三角形已写入白板" }],
        },
      ]),
    );
  try {
    expect(
      await runVoiceAgent("在空白处画三角形", [], new AbortController().signal),
    ).toBe("三角形已写入白板");
    expect(post.mock.calls[0][2].tool_choice).toBe("required");
    expect(api.getSceneElements()).toHaveLength(original.length + 1);
    expect(api.getSceneElements().slice(0, original.length)).toEqual(original);
    expect(api.getSceneElements().at(-1)).toMatchObject({
      type: "freedraw",
      x: 400,
      y: 300,
    });
    expect(post).toHaveBeenCalledTimes(3);
  } finally {
    release();
  }
});

it("rejects a write request answered only by voice_answer or completion text", async () => {
  saveSettings({ ...defaults, apiKey: "configured", speech: "cloud" }, false);
  const api = sceneAPI();
  const original = api.getSceneElements();
  const release = registerCanvasCommands(api);
  const response = (id: string, output: unknown[]) => ({
    status: 200,
    stream: false,
    data: JSON.stringify({ id, status: "completed", output }),
  });
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(
      response("claimed", [
        {
          type: "function_call",
          name: "voice_answer",
          call_id: "fake",
          arguments: JSON.stringify({ text: "已经画好了" }),
        },
      ]),
    )
    .mockResolvedValue(
      response("claimed-again", [
        {
          type: "message",
          content: [{ type: "output_text", text: "已经画好了" }],
        },
      ]),
    );
  try {
    const preview = vi.fn();
    const signal = new AbortController().signal;
    await expect(
      runVoiceAgent("手绘电路图", [], signal, signal, preview),
    ).rejects.toThrow();
    expect(
      (post.mock.calls[0][2].tools as { name: string }[]).some(
        (tool) => tool.name === "voice_answer",
      ),
    ).toBe(false);
    expect(preview).not.toHaveBeenCalled();
    expect(api.getSceneElements()).toBe(original);
  } finally {
    release();
  }
});

it("repairs the three-position dictated board before committing a topic in place of its definition", async () => {
  const write = vi.fn().mockResolvedValue({ ids: ["a", "b", "c"] });
  const stop = classroomCommands.register("canvas.ink", "Write labels", write);
  const request =
    "现在帮我在左上角写牛顿定律，在居中位置写第一节课，在第一节课下面写牛顿定律的概念。";
  const labels = (last: string) => [
    { text: "牛顿定律", position: [40, 40] },
    { text: "第一节课", position: [400, 160] },
    { text: last, position: [400, 240] },
  ];
  const output = (id: string, data: unknown[]) => ({
    status: 200,
    stream: false,
    data: JSON.stringify({ id, status: "completed", output: data }),
  });
  const batch = (id: string, last: string) =>
    output(id, [
      {
        type: "function_call",
        name: "board_draw",
        call_id: id,
        arguments: JSON.stringify({ labels: labels(last) }),
      },
    ]);
  const definition = "合外力等于质量乘以加速度，方向与加速度一致。";
  const post = vi
    .spyOn(transport, "postAI")
    .mockResolvedValueOnce(batch("initial", "牛顿定律的概念"))
    .mockResolvedValueOnce(batch("repair", definition))
    .mockResolvedValueOnce(
      output("done", [
        { type: "message", content: [{ type: "output_text", text: "已写好" }] },
      ]),
    );
  try {
    await runVoiceAgent(request, [], new AbortController().signal);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0].labels).toEqual(labels(definition));
    expect(JSON.stringify(post.mock.calls[1][2].input)).toContain(
      "actual explanation",
    );
  } finally {
    stop();
  }
});

it.each([
  ["讲解这页课件", "canvas.snapshot"],
  ["帮我解答摄像头前的题目", "voice.cameraFrame"],
])(
  "provides the requested live image on the first agent call for %s",
  async (question, name) => {
    const image = "data:image/jpeg;base64,AQ==";
    const capture = vi.fn().mockResolvedValue({ image });
    const release = classroomCommands.register(name, "@internal", capture);
    const post = vi.spyOn(transport, "postAI").mockResolvedValue({
      status: 200,
      stream: false,
      data: JSON.stringify({
        id: "look",
        status: "completed",
        output: [
          {
            type: "function_call",
            name: "voice_answer",
            call_id: "answer",
            arguments: JSON.stringify({ text: "结果为四" }),
          },
        ],
      }),
    });
    try {
      expect(
        await runVoiceAgent(question, [], new AbortController().signal),
      ).toBe("结果为四");
      expect(post).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(post.mock.calls[0][2].input)).toContain(image);
      expect(capture).toHaveBeenCalledTimes(1);
    } finally {
      release();
    }
  },
);
