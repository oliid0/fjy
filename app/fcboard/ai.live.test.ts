import { strictEqual } from "node:assert";
import { readFileSync, writeFileSync } from "node:fs";
import { transferableAbortController } from "node:util";

import { it } from "vitest";

import { creativeImagePlan } from "./selectionImagePrompt";

import { chat } from "./ai";
import { generateQuiz, quizDocument } from "./quiz";
import { verifyQuizAnswer } from "./quizRequests";
import { defaults, saveSettings } from "./settings";
import protractor from "./factory-gizmo-icons/protractor.json";
import { insertGeneratedImage } from "./imageGeneration";
import { sceneAPI } from "./test/scene";
import { registerCanvasCommands } from "./canvasCommands";
import { registerBoardAgents } from "./boardAgents";
import { agentResponsesEndpoint, runResponsesAgent } from "./responsesAgent";
import { classroomCommands, executeBoardCommand } from "./commands";
import { runVoiceAgent } from "./voiceAgent";

import type { BoardTask } from "./boardAgents";
import type { Command } from "./commands";

/** Opt-in only: never sends requests during ordinary tests or without a supplied key. */
const live = process.env.FCBOARD_LIVE === "1" && !!process.env.hs_apikey;
const traces: {
  model: string;
  tier?: string;
  search: boolean;
  status: number;
  reference?: boolean;
  decomposition?: boolean;
  stream?: Record<string, unknown>;
}[] = [];
const reports: Record<string, unknown> = {};
const observations: Promise<void>[] = [];
const observeStream = async (
  response: Response,
  target: Record<string, unknown>,
) => {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      raw += decoder.decode(next.value, { stream: true });
    }
  } catch (failure) {
    target.failure = (failure as Error).name;
  } finally {
    reader.releaseLock();
  }
  let visible = 0;
  let reasoning = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data:")) {
      continue;
    }
    try {
      const packet = JSON.parse(line.slice(5).trim());
      for (const choice of packet.choices || []) {
        visible += (choice.delta?.content || "").length;
        reasoning += (choice.delta?.reasoning_content || "").length;
        if (choice.finish_reason) {
          target.finishReason = choice.finish_reason;
        }
        if (choice.delta?.annotations || choice.message?.annotations) {
          target.citations =
            choice.delta?.annotations || choice.message?.annotations;
        }
      }
      if (packet.usage) {
        target.usage = packet.usage;
      }
      if (packet.error) {
        target.errorCode = packet.error.code;
      }
    } catch {
      /* DONE or an aborted partial frame. */
    }
  }
  target.textCharacters = visible;
  target.reasoningCharacters = reasoning;
};

const nativeFetch = globalThis.fetch;
const settings = () => ({ ...defaults, apiKey: process.env.hs_apikey || "" });

class PngDimensions {
  naturalWidth = 0;
  naturalHeight = 0;
  src = "";

  async decode() {
    const bytes = Buffer.from(this.src.split(",")[1], "base64");
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    expect(bytes.subarray(12, 16).toString()).toBe("IHDR");
    this.naturalWidth = bytes.readUInt32BE(16);
    this.naturalHeight = bytes.readUInt32BE(20);
  }
}

it.runIf(live)(
  "LIVE: continues native Responses function calls until actual editable pen work is complete",
  async () => {
    const started = Date.now();
    const api = sceneAPI();
    const stop = registerCanvasCommands(api);
    const calls: Command[] = [];
    try {
      const result = await runResponsesAgent({
        endpoint: agentResponsesEndpoint(settings().endpoint)!,
        settings: settings(),
        signal: new AbortController().signal,
        current: () => true,
        dispatch: (command, signal) => {
          calls.push(command);
          return executeBoardCommand(command, signal);
        },
        allowed: (name) => name === "canvas.ink",
        messages: [
          {
            role: "system",
            content:
              "你是白板操作Agent。调用提供的真实工具执行用户目标，根据工具结果完成后再简要报告。不要只输出计划，不调用截图，不插入文字。",
          },
          {
            role: "user",
            content:
              "使用board_draw，在实际画布坐标(400,300)、(430,280)、(460,300)之间用笔画一条折线，select=false。只执行一次，收到真实结果后说明已完成。",
          },
        ],
      });
      const ink = api
        .getSceneElements()
        .filter((element) => element.type === "freedraw");
      expect(ink).toHaveLength(1);
      expect(ink[0]).toMatchObject({
        x: 400,
        y: 300,
        points: [
          [0, 0],
          [30, -20],
          [60, 0],
        ],
      });
      expect(result.summary.trim()).not.toBe("");
      await runResponsesAgent({
        endpoint: agentResponsesEndpoint(settings().endpoint)!,
        settings: settings(),
        signal: new AbortController().signal,
        current: () => true,
        dispatch: (command, signal) => {
          calls.push(command);
          return executeBoardCommand(command, signal);
        },
        allowed: (name) => name === "canvas.erase",
        messages: [
          {
            role: "user",
            content:
              "调用 board_erase，只擦掉刚才折线在 (415,270)、(445,270)、(445,295)、(415,295) 围成的区域内的部分。四点是白板实际场景坐标。保留区域外的两侧，使用 region，不传 ids。",
          },
        ],
      });
      const remaining = api.getSceneElements();
      expect(
        remaining.filter((element) => element.type === "freedraw"),
      ).toHaveLength(2);
      expect(
        remaining.filter((element) => element.type === "text"),
      ).toHaveLength(1);
      reports.responsesAgent = {
        success: true,
        elapsedMs: Date.now() - started,
        strokes: ink.length,
        remainingFragments: 2,
      };
    } finally {
      reports.responsesInkCalls = calls;
      stop();
    }
  },
  180000,
);

beforeEach(() => {
  if (!live) {
    return;
  }
  // Node fetch rejects jsdom's otherwise-compatible AbortSignal brand.
  const nativeController = transferableAbortController();
  vi.stubGlobal("AbortController", nativeController.constructor);
  vi.stubGlobal("AbortSignal", nativeController.signal.constructor);
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}"));
      let response: Response;
      try {
        response = await nativeFetch(input, init);
      } catch (failure) {
        const error = failure as Error & {
          cause?: { code?: string; message?: string };
        };
        reports.transport = {
          name: error.name,
          message: error.message.replaceAll(
            process.env.hs_apikey || "__missing__",
            "[redacted]",
          ),
          cause: error.cause?.code,
        };
        throw failure;
      }
      const trace = {
        model: body.model,
        tier: body.service_tier,
        search:
          !!body.web_search_options ||
          !!body.tools?.some(
            (tool: { type: string }) => tool.type === "web_search",
          ),
        status: response.status,
        reference: !!body.image,
        decomposition: !!body.layer_decomposition,
        stream: {} as Record<string, unknown>,
      };
      traces.push(trace);
      if (response.headers.get("content-type")?.includes("text/event-stream")) {
        observations.push(observeStream(response.clone(), trace.stream));
      }
      return response;
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await Promise.allSettled(observations);
  if (live) {
    writeFileSync(
      process.env.FCBOARD_LIVE_REPORT || "/tmp/fjy-live-model-report.json",
      JSON.stringify({ reports, requests: traces }, null, 2),
    );
  }
});

it.runIf(live)(
  "LIVE: completes a default-model fast request through the actual application stream parser",
  async () => {
    const started = Date.now();
    const answer = await chat(
      [{ role: "user", content: "请只输出 OK 两个英文字母。" }],
      undefined,
      settings(),
    );
    expect(answer.trim()).toBe("OK");
    reports.default = {
      success: true,
      elapsedMs: Date.now() - started,
      answer,
    };
  },
  100000,
);

it.runIf(live)(
  "LIVE: sends a different account-listed model using ordinary parameters",
  async () => {
    const started = Date.now();
    const model = "doubao-seed-2-1-lite-260915";
    const before = traces.length;
    const answer = await chat(
      [{ role: "user", content: "计算一加一，只输出阿拉伯数字答案。" }],
      undefined,
      { ...settings(), model },
    );
    expect(answer.trim()).toBe("2");
    expect(
      traces.slice(before).every((request) => request.tier === undefined),
    ).toBe(true);
    reports.custom = {
      success: true,
      model,
      elapsedMs: Date.now() - started,
      answer,
    };
  },
  100000,
);

it.runIf(live)(
  "LIVE: routes an actual image to the configured vision model without fast parameters",
  async () => {
    const started = Date.now();
    const before = traces.length;
    const vision = "doubao-seed-2-1-lite-260915";
    const answer = await chat(
      [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "图中的数学测量工具叫什么？只回答中文名称。",
            },
            { type: "image_url", image_url: { url: protractor.gray.dataURL } },
          ],
        },
      ],
      undefined,
      { ...settings(), ocrModel: vision },
    );
    expect(answer).toContain("量角器");
    expect(
      traces
        .slice(before)
        .every(
          (request) => request.model === vision && request.tier === undefined,
        ),
    ).toBe(true);
    reports.vision = {
      success: true,
      model: vision,
      elapsedMs: Date.now() - started,
      answer,
    };
  },
  100000,
);

it.runIf(live)(
  "LIVE: chooses the Android action for a simple voice request without capturing the board",
  async () => {
    saveSettings(settings(), false);
    const launch = vi.fn(() => ({ status: "opened" }));
    const capture = vi.fn();
    const releases = [
      classroomCommands.register(
        "system.action",
        'Run one Android system action. Use open or 打开 followed by the exact installed app label. For example {"text":"打开相机"}.',
        launch,
      ),
      classroomCommands.register("canvas.snapshot", "@internal", capture),
    ];
    try {
      const answer = await runVoiceAgent(
        "打开相机",
        [],
        new AbortController().signal,
      );
      expect(launch).toHaveBeenCalledTimes(1);
      expect(launch).toHaveBeenCalledWith(
        expect.objectContaining({
          text: expect.stringMatching(/相机|camera/i),
        }),
      );
      expect(capture).not.toHaveBeenCalled();
      expect(answer).toMatch(/相机|camera/i);
    } finally {
      releases.forEach((release) => release());
      localStorage.clear();
      sessionStorage.clear();
    }
  },
  100000,
);

it.runIf(live)(
  "LIVE: turns the requested page and answers from newly captured pixels",
  async () => {
    const started = Date.now();
    saveSettings(
      {
        ...settings(),
        speech: "cloud",
        ocrModel: "doubao-seed-2-1-lite-260915",
      },
      false,
    );
    let page = 1;
    const capture = vi.fn(() => ({
      name: "测量工具.pdf",
      page,
      text: "",
      image: page === 2 ? protractor.gray.dataURL : undefined,
    }));
    const next = vi.fn((args: Record<string, unknown>) => {
      page = 2;
      classroomCommands.touch(args.signal as AbortSignal);
      return { changed: true, page };
    });
    const releases = [
      classroomCommands.register("canvas.snapshot", "@internal", capture),
      classroomCommands.register(
        "document.next",
        "Turn the current document to its next page.",
        next,
      ),
      classroomCommands.context("document", () => ({
        id: "measurement",
        page,
      })),
    ];
    try {
      const captions = vi.fn();
      const turn = new AbortController();
      const answer = await runVoiceAgent(
        "请用 document.next 翻到下一页。然后看新页面上的工具是什么，只用中文回答名称。",
        [],
        turn.signal,
        turn.signal,
        captions,
      );
      expect(next).toHaveBeenCalledTimes(1);
      expect(
        capture.mock.results.some(
          ({ value }) => value?.page === 2 && !!value.image,
        ),
      ).toBe(true);
      expect(answer).toContain("量角器");
      expect(captions).toHaveBeenLastCalledWith(
        expect.stringContaining("量角器"),
      );
      reports.voicePageVision = {
        success: true,
        page,
        elapsedMs: Date.now() - started,
      };
    } finally {
      releases.forEach((release) => release());
      localStorage.clear();
      sessionStorage.clear();
    }
  },
  100000,
);

it.runIf(live)(
  "LIVE: voice starts an illustration task and the real service inserts its returned image ID",
  async () => {
    const started = Date.now();
    saveSettings({ ...settings(), speech: "cloud" }, false);
    vi.stubGlobal("Image", PngDimensions);
    const api = sceneAPI();
    const stopCommands = registerCanvasCommands(api);
    const stopTasks = registerBoardAgents();
    const turn = new AbortController();
    try {
      await runVoiceAgent(
        "只调用一次 board_image，生成一张深蓝背景的月球科普插图并插入白板。提交后保持可以继续对话。",
        [],
        turn.signal,
      );
      const tasks = (await classroomCommands.execute({
        name: "agent.inspect",
      })) as BoardTask[];
      expect(tasks).toHaveLength(1);
      expect(tasks[0].command).toBe("image.generate");
      const task = (await classroomCommands.execute({
        name: "agent.wait",
        args: { id: tasks[0].id, signal: AbortSignal.timeout(90000) },
      })) as BoardTask;
      const images = api
        .getSceneElements()
        .filter((element) => element.type === "image");
      expect(images).toHaveLength(1);
      expect(task.result).toEqual({ ids: [images[0].id] });
      expect(
        traces.some(
          ({ model, status }) =>
            model === settings().imageModel && status === 200,
        ),
      ).toBe(true);
      reports.voiceImage = {
        success: true,
        elapsedMs: Date.now() - started,
        width: images[0].width,
      };
    } finally {
      turn.abort();
      stopTasks();
      stopCommands();
      localStorage.clear();
      sessionStorage.clear();
    }
  },
  180000,
);

it.runIf(live)(
  "LIVE: corrects a mistaken interval answer by independently solving the problem",
  async () => {
    const result = await verifyQuizAnswer(
      {
        type: "single",
        question:
          "f(x)关于 x=3 对称，在 [3,+∞) 上严格递增。若 f(m−1)<f(2)，求 m 的取值范围。",
        options: ["(−∞,3)", "(3,+∞)", "(3,5)", "(−∞,3)∪(5,+∞)"],
        answer: ["A"],
      },
      undefined,
      AbortSignal.timeout(80000),
      settings(),
    );
    expect(result.answer).toEqual(["C"]);
    reports.answerVerification = result.answer;
  },
  90000,
);

it.runIf(live)(
  "LIVE: researches and generates ten answerable high-school math cards using Chat Completions",
  async () => {
    const started = Date.now();
    saveSettings(settings(), false);
    const quiz = await generateQuiz(
      "出10道高一数学单项选择题，涵盖集合与函数，每题4个选项。请联网检索公开试题或教材练习，保留真实出处，并逐题核算。",
      new AbortController().signal,
    );
    strictEqual(quiz.questions.length, 10, quiz.errors?.join("\n"));
    expect(
      quiz.questions.every(
        (question) =>
          question.type === "single" &&
          question.options?.length === 4 &&
          question.answer.length === 1,
      ),
    ).toBe(true);
    writeFileSync("/tmp/fjy-live-quiz.json", JSON.stringify(quiz, null, 2));
    writeFileSync("/tmp/fjy-live-quiz.html", quizDocument(quiz));
    reports.quiz = {
      success: true,
      count: quiz.questions.length,
      elapsedMs: Date.now() - started,
      sources: quiz.sources,
    };
  },
  180000,
);

it.runIf(live).each(["text", "drawing"])(
  "LIVE: creative %s screenshot generates and inserts the intended image",
  async (kind) => {
    const filename =
      kind === "text"
        ? "/tmp/fjy-magic-handwritten-text.png"
        : "/tmp/fjy-magic-dog-sketch.png";
    const input = `data:image/png;base64,${readFileSync(filename).toString(
      "base64",
    )}`;
    saveSettings(
      { ...settings(), ocrModel: "doubao-seed-2-1-lite-260915" },
      false,
    );
    const started = Date.now();
    const signal = new AbortController().signal;
    vi.stubGlobal("Image", PngDimensions);
    if (kind === "drawing") {
      // The live drawing fixture is already cropped; jsdom cannot encode pixels.
      vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue(input);
    }
    const { prompt, referenceImage, transparent } = await creativeImagePlan(
      input,
      signal,
    );
    expect(!!referenceImage).toBe(kind === "drawing");
    const api = sceneAPI();
    const requestCount = traces.length;
    const source = api.getSceneElements().map((element) => element.id);
    await insertGeneratedImage(api, prompt, signal, {
      referenceImage,
      transparent,
      bounds: {
        left: 100,
        top: 100,
        right: 700,
        bottom: kind === "text" ? 150 : 500,
      },
      replaceIds: source,
    });
    expect(traces.length - requestCount).toBe(1);
    expect(traces.at(-1)?.decomposition).toBe(false);
    const inserted = api.getSceneElements()[0];
    expect(api.getSceneElements()).toHaveLength(1);
    expect(inserted.type).toBe("image");
    const file = vi.mocked(api.addFiles).mock.calls[0][0][0];
    writeFileSync(
      `/tmp/fjy-magic-${kind}-result.png`,
      Buffer.from(file.dataURL.split(",")[1], "base64"),
    );
    reports[`magic_${kind}`] = {
      success: true,
      elapsedMs: Date.now() - started,
      prompt,
      reference: !!referenceImage,
      width: inserted.width,
      height: inserted.height,
    };
  },
  120000,
);
