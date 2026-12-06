import * as i18n from "@fcboard/fcboard/i18n";
import { t } from "@fcboard/fcboard/i18n";
import { Capacitor } from "@capacitor/core";

import { boardContext, chat, parseJSON } from "./ai";
import { Classroom } from "./native";
import { sceneAPI } from "./test/scene";
import {
  currentSettings,
  defaults,
  saveSettings,
  validateEndpoint,
} from "./settings";

vi.mock("./native", async (original) => ({
  ...(await original<typeof import("./native")>()),
  Classroom: {
    addListener: vi.fn(),
    cancelAIStream: vi.fn(),
    postAIStream: vi.fn(),
    captureFrame: vi.fn(),
  },
}));

describe("AI configuration and transport", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });
  it("uses the requested default endpoint and requires a real model and key", async () => {
    expect(currentSettings().endpoint).toBe(
      "https://ark.cn-beijing.volces.com/api/v3/responses",
    );
    await expect(chat([{ role: "user", content: "hello" }])).rejects.toThrow(
      t(
        "fcboard.set_an_api_key_and_a_vision_model_or_endpoint_id_in_ai_settings",
      ),
    );
  });
  it("keeps keys in the session unless explicitly remembered", () => {
    saveSettings(
      { ...defaults, apiKey: "test-secret", speechKey: "speech-secret" },
      false,
    );
    expect(localStorage.getItem("fcboard-settings")).not.toContain(
      "test-secret",
    );
    expect(currentSettings().apiKey).toBe("test-secret");
    sessionStorage.clear();
    expect(currentSettings().apiKey).toBe("");
    saveSettings({ ...defaults, apiKey: "remembered-key" }, true);
    sessionStorage.clear();
    expect(currentSettings().apiKey).toBe("remembered-key");
  });
  it("upgrades the previous default image model once while preserving custom models and later choices", () => {
    localStorage.setItem(
      "fcboard-settings",
      JSON.stringify({ imageModel: "doubao-seedream-5-0-flash-260915" }),
    );
    expect(currentSettings().imageModel).toBe("doubao-seedream-5-5-261028");
    saveSettings(
      { ...defaults, imageModel: "doubao-seedream-5-0-flash-260915" },
      false,
    );
    expect(currentSettings().imageModel).toBe(
      "doubao-seedream-5-0-flash-260915",
    );
    localStorage.setItem(
      "fcboard-settings",
      JSON.stringify({ imageModel: "custom-deployment" }),
    );
    expect(currentSettings().imageModel).toBe("custom-deployment");
  });
  it("ignores obsolete screenshot and assistant mode preferences", () => {
    localStorage.setItem(
      "fcboard-settings",
      JSON.stringify({ selectionImages: false, assistantVoice: "duplex" }),
    );
    expect(currentSettings()).not.toHaveProperty("selectionImages");
    expect(currentSettings()).not.toHaveProperty("assistantVoice");
  });
  it("reads real board text without encoding a screenshot when capture is disabled", async () => {
    const api = sceneAPI();
    const encode = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL");
    const result = await boardContext(
      api,
      false,
      api.getSceneElements(),
      undefined,
      false,
    );
    expect(result.text).toBe("学生的题目");
    expect(result.elements).toEqual(api.getSceneElements());
    expect(result.image).toBeUndefined();
    expect(encode).not.toHaveBeenCalled();
  });
  it("accepts secure and LAN endpoints and blocks executable URLs", () => {
    expect(validateEndpoint("http://192.168.1.2:8080/chat")).toContain(
      "192.168.1.2",
    );
    expect(() => validateEndpoint("data:text/plain,invalid")).toThrow();
    expect(() => validateEndpoint("http://public.example/chat")).toThrow();
    expect(() =>
      validateEndpoint("http://localhost.attacker.example/chat"),
    ).toThrow();
    expect(() =>
      validateEndpoint("http://192.168.attacker.example/chat"),
    ).toThrow();
    expect(() =>
      validateEndpoint("https://key:secret@api.example/chat"),
    ).toThrow();
  });
  it("sends the selected model and reports upstream failures", async () => {
    saveSettings(
      { ...defaults, apiKey: "test-key", model: "visual-model" },
      false,
    );
    const fetcher = vi.fn().mockResolvedValue({
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "answer" } }],
        }),
    });
    vi.stubGlobal("fetch", fetcher);
    expect(await chat([{ role: "user", content: "hello" }])).toBe("answer");
    expect(JSON.parse(fetcher.mock.calls[0][1].body).model).toBe(
      "visual-model",
    );
    fetcher.mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: { message: "invalid key" } }),
    });
    await expect(chat([])).rejects.toThrow("invalid key");
  });
  it("sends complete Ark vision requests to Chat Completions with the original image", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "1+1=" } }],
        }),
    });
    vi.stubGlobal("fetch", fetcher);
    const reply = await chat(
      [
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: "data:image/png;base64,test" },
            },
            { type: "text", text: "识别文字" },
          ],
        },
      ],
      undefined,
      {
        ...defaults,
        model: "doubao-seed-evolving",
        apiKey: "test-key",
        endpoint: "https://ark.cn-beijing.volces.com/api/v3/responses",
      },
      { maxTokens: 256 },
    );
    expect(reply).toBe("1+1=");
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body).toMatchObject({
      model: "doubao-seed-evolving",
      stream: false,
      max_tokens: 256,
      messages: [
        {
          role: "system",
          content: expect.stringContaining("active interface language"),
        },
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: "data:image/png;base64,test" },
            },
            { type: "text", text: "识别文字" },
          ],
        },
      ],
    });
    expect(body.input).toBeUndefined();
    expect(fetcher.mock.calls[0][0]).toMatch(/\/chat\/completions$/);
    expect(body.service_tier).toBeUndefined();
    expect(body.reasoning).toBeUndefined();
  });

  it("parses fenced JSON and refuses malformed responses", () => {
    expect(parseJSON('```json\n{"action":"plot"}\n```')).toEqual({
      action: "plot",
    });
    expect(() => parseJSON("not JSON")).toThrow();
  });

  it("replaces connection settings and session keys without clearing the new values", () => {
    localStorage.setItem(
      "fcboard-settings",
      JSON.stringify({ endpoint: defaults.endpoint, model: "old-model" }),
    );
    sessionStorage.setItem(
      "fcboard-keys",
      JSON.stringify({ apiKey: "old-key" }),
    );
    expect(currentSettings()).toMatchObject({
      model: "old-model",
      apiKey: "old-key",
    });
    saveSettings({ ...defaults, model: "new-model", apiKey: "new-key" }, false);
    expect(currentSettings()).toMatchObject({
      model: "new-model",
      apiKey: "new-key",
    });
  });

  it("times out even when a caller supplies a cancellation signal", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    const caller = new AbortController();
    const request = chat([], caller.signal, {
      ...defaults,
      model: "test",
      apiKey: "test",
    });
    const result = expect(request).rejects.toThrow(
      t(
        "fcboard.ai_request_timed_out_check_your_connection_or_try_again_later",
      ),
    );
    await vi.advanceTimersByTimeAsync(90000);
    await result;
  });

  it("cancels native requests promptly and ignores their late results", async () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    let finish!: (
      value: Awaited<ReturnType<typeof Classroom.postAIStream>>,
    ) => void;
    vi.spyOn(Classroom, "addListener").mockResolvedValue({
      remove: vi.fn().mockResolvedValue(undefined),
    });
    vi.spyOn(Classroom, "cancelAIStream").mockResolvedValue(undefined);
    vi.spyOn(Classroom, "postAIStream").mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const caller = new AbortController();
    const request = chat([], caller.signal, {
      ...defaults,
      model: "test",
      apiKey: "test",
    });
    await vi.waitFor(() => expect(finish).toBeDefined());
    caller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    finish({
      status: 200,
      data: JSON.stringify({
        id: crypto.randomUUID(),
        status: "completed",
        output: [
          {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "stale" }],
          },
        ],
      }),
      stream: false,
    });
  });

  it("reports a non-JSON gateway response and accepts text content parts", async () => {
    const settings = { ...defaults, model: "test", apiKey: "test" };
    const fetcher = vi.fn().mockResolvedValue({
      status: 502,
      text: async () => "<html>gateway error</html>",
    });
    vi.stubGlobal("fetch", fetcher);
    await expect(chat([], undefined, settings)).rejects.toThrow("502");
    fetcher.mockResolvedValue({
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: [{ type: "text", text: "answer" }] },
            },
          ],
        }),
    });
    expect(await chat([], undefined, settings)).toBe("answer");
    expect(currentSettings().model).toBe("doubao-seed-2-1-lite-260915");
  });
});

vi.mock("@capacitor/core", async (original) => ({
  ...(await original<typeof import("@capacitor/core")>()),
  CapacitorHttp: { post: vi.fn() },
}));

it.each([
  ["local", "cloud"],
  ["system", "system"],
] as const)(
  "resolves native %s speech to %s with a configured speech key",
  (speech, expected) => {
    const platform = vi
      .spyOn(Capacitor, "isNativePlatform")
      .mockReturnValue(true);
    try {
      localStorage.setItem(
        "fcboard-settings",
        JSON.stringify({ speech, speechKey: "speech-test" }),
      );
      expect(currentSettings().speech).toBe(expected);
      saveSettings({ ...defaults, speech, speechKey: "speech-test" }, false);
      expect(currentSettings().speech).toBe(expected);
    } finally {
      platform.mockRestore();
      localStorage.clear();
      sessionStorage.clear();
    }
  },
);

it.each(["chat/completions", "responses"])(
  "sends Spanish UI output policy while preserving multilingual source on %s, and lets voice follow input",
  async (route) => {
    vi.spyOn(i18n, "getLanguage").mockReturnValue({
      code: "es-ES",
      label: "Español",
    });
    const messages: import("./ai").Message[] = [
      {
        role: "system",
        content: 'Return JSON {"answer":"text"}; preserve exact source fields.',
      },
      { role: "user", content: "Explain this English sentence: Good morning." },
    ];
    const before = JSON.stringify(messages);
    const fetcher = vi.fn().mockResolvedValue({
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [
            { finish_reason: "stop", message: { content: "respuesta" } },
          ],
        }),
    });
    vi.stubGlobal("fetch", fetcher);
    const settings = {
      ...defaults,
      apiKey: "test",
      model: "language-model",
      endpoint: `https://example.com/v1/${route}`,
    };
    try {
      await chat(messages, undefined, settings);
      const first = JSON.parse(fetcher.mock.calls[0][1].body);
      const content = first.messages;
      expect(content[0].content).toContain(
        "active interface language is es-ES",
      );
      expect(content[0].content).toContain("any language");
      expect(content[0].content).toContain(
        "translation target languages take priority",
      );
      expect(content[1]).toEqual(messages[1]);
      await chat(messages, undefined, settings, { responseLanguage: "input" });
      const second = JSON.parse(fetcher.mock.calls[1][1].body);
      expect(second.messages[0].content).toContain(
        "respond in the language of the actual spoken/written request",
      );
      expect(second.messages[0].content).not.toContain(
        "active interface language",
      );
      expect(JSON.stringify(messages)).toBe(before);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  },
);

it("captures the actual native word region including WebView pixels at the current zoom instead of exporting the full sentence", async () => {
  const api = sceneAPI();
  const state = api.getAppState();
  vi.spyOn(api, "getAppState").mockReturnValue({
    ...state,
    offsetLeft: 40,
    offsetTop: 20,
    scrollX: 10,
    scrollY: -5,
    zoom: { value: 2 as typeof state.zoom.value },
  });
  vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
  vi.stubGlobal("innerWidth", 1000);
  vi.stubGlobal("innerHeight", 500);
  document.documentElement.classList.add("fc-native-scene");
  vi.mocked(Classroom.captureFrame).mockResolvedValue({
    image: "data:image/jpeg;base64,actual-word",
  });
  const exportCanvas = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL");
  try {
    const result = await boardContext(api, false, api.getSceneElements(), {
      left: 100,
      top: 50,
      right: 200,
      bottom: 90,
    });
    expect(Classroom.captureFrame).toHaveBeenCalledWith({
      region: { x: 0.26, y: 0.22, width: 0.2, height: 0.16 },
    });
    expect(result.image).toBe("data:image/jpeg;base64,actual-word");
    expect(result.imageViewport).toEqual({
      left: 100,
      top: 50,
      right: 200,
      bottom: 90,
    });
    expect(exportCanvas).not.toHaveBeenCalled();
  } finally {
    document.documentElement.classList.remove("fc-native-scene");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it("encodes an opaque board crop with committed and live ink at different layer resolutions", async () => {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const api = sceneAPI();
  const state = api.getAppState();
  vi.spyOn(api, "getAppState").mockReturnValue({
    ...state,
    width: 100,
    height: 80,
    viewBackgroundColor: "transparent",
  });
  const base = createCanvas(200, 160);
  const baseContext = base.getContext("2d");
  baseContext.fillStyle = "red";
  baseContext.fillRect(40, 40, 40, 40);
  const live = createCanvas(100, 80);
  const liveContext = live.getContext("2d");
  liveContext.fillStyle = "blue";
  liveContext.fillRect(25, 25, 10, 10);
  const canvas = (value: typeof base) => value as unknown as HTMLCanvasElement;
  const output = createCanvas(1, 1);
  vi.spyOn(document, "querySelector").mockReturnValueOnce(canvas(base));
  vi.spyOn(document, "querySelectorAll").mockReturnValueOnce([
    canvas(base),
    canvas(live),
  ] as unknown as NodeListOf<HTMLCanvasElement>);
  vi.spyOn(document, "createElement").mockReturnValueOnce(canvas(output));
  try {
    const frame = await boardContext(api, false, api.getSceneElements(), {
      left: 10,
      top: 10,
      right: 50,
      bottom: 50,
    });
    const png = await loadImage(frame.image!);
    expect([png.width, png.height]).toEqual([80, 80]);
    const decoded = createCanvas(80, 80).getContext("2d");
    decoded.drawImage(png, 0, 0);
    const rgba = (x: number, y: number) => [
      ...decoded.getImageData(x, y, 1, 1).data,
    ];
    expect(rgba(5, 5)).toEqual([255, 255, 255, 255]);
    expect(rgba(24, 24)).toEqual([255, 0, 0, 255]);
    expect(rgba(40, 40)).toEqual([0, 0, 255, 255]);
  } finally {
    vi.restoreAllMocks();
  }
});
