import * as i18n from "@fcboard/fcboard/i18n";

import * as ai from "./ai";
import * as startup from "./boardStartup";
import * as digitalInk from "./digitalInk";
import {
  calculationAnswerText,
  recognizeInkContent,
  inkRecognitionDelay,
  prepareInkAssist,
  scheduleMathPreparation,
} from "./inkRecognition";
import { defaults, saveSettings } from "./settings";
import { languageStudy } from "./test/language";
import * as ocr from "./ocr";
import * as localTranslation from "./localTranslation";
import * as computation from "./mathComputation";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

it("reuses the locally verified candidate result instead of calculating complex LaTeX twice", async () => {
  const latex = String.raw`\sin(30^\circ)`;
  const calculate = vi
    .spyOn(computation, "calculateAsync")
    .mockResolvedValue("1/2");
  vi.spyOn(ocr, "recognizeHandwriting").mockImplementation(
    async (_capture, _signal, _progress, _kind, accept) => {
      expect(await accept!(latex)).toBe(true);
      return latex;
    },
  );
  const result = await recognizeInkContent(
    "calculation",
    vi.fn(),
    [],
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    kind: "calculation",
    expression: latex,
    answer: "1/2",
  });
  expect(calculate).toHaveBeenCalledTimes(1);
});

it("keeps local OCR and translation available without an AI key", async () => {
  saveSettings({ ...defaults, apiKey: "" }, false);
  const model = vi.spyOn(ai, "chat");
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValue("hello");
  const translate = vi
    .spyOn(localTranslation, "translateLocally")
    .mockResolvedValue({ language: "en", translation: "你好" });
  const result = await recognizeInkContent(
    "language",
    vi.fn(),
    [
      [
        [20, 20],
        [40, 30],
      ],
    ],
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    kind: "language",
    text: "hello",
    study: { backend: "local", translation: "你好", grammar: "", examples: [] },
  });
  expect(recognize).toHaveBeenCalledTimes(1);
  expect(translate).toHaveBeenCalledTimes(1);
  expect(model).not.toHaveBeenCalled();
});

it("sends cloud language ink directly as one cropped image request without OCR", async () => {
  saveSettings(
    {
      ...defaults,
      apiKey: "configured",
      translationProvider: "cloud",
    },
    false,
  );
  const study = { ...languageStudy, term: "Bonjour", language: "fr" };
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValue("Bonjour");
  const model = vi.spyOn(ai, "chat").mockResolvedValue(study.translation);
  const result = await recognizeInkContent(
    "language",
    async () => "data:image/png;base64,word",
    [
      [
        [0, 0],
        [30, 40],
      ],
    ],
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    kind: "language",
    translation: study.translation,
  });
  expect(recognize).not.toHaveBeenCalled();
  expect(model).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(model.mock.calls[0][0])).toContain(
    "data:image/png;base64,word",
  );
});

it("keeps local language recognition independent of cloud OCR and forwards text immediately", async () => {
  saveSettings(
    {
      ...defaults,
      apiKey: "configured",
      translationProvider: "local",
      inkLanguage: "es-ES",
    },
    false,
  );
  const recognize = vi
    .spyOn(ocr, "recognizeHandwriting")
    .mockResolvedValue("Buenos días");
  const capture = vi.fn();
  const translate = vi
    .spyOn(localTranslation, "translateLocally")
    .mockResolvedValue({ language: "es", translation: "早上好" });
  await recognizeInkContent(
    "language",
    capture,
    [
      [
        [0, 0],
        [20, 20],
      ],
    ],
    new AbortController().signal,
  );
  expect(recognize.mock.calls[0][7]).toBe(true);
  expect(capture).not.toHaveBeenCalled();
  expect(translate.mock.calls[0][0]).toBe("Buenos días");
});

it("never starts local OCR or translation after a failed cloud image request", async () => {
  saveSettings(
    { ...defaults, apiKey: "configured", translationProvider: "cloud" },
    false,
  );
  vi.spyOn(ai, "chat").mockRejectedValue(new Error("vision unavailable"));
  const recognize = vi.spyOn(ocr, "recognizeHandwriting");
  const translate = vi.spyOn(localTranslation, "translateLocally");
  await expect(
    recognizeInkContent(
      "language",
      async () => "data:image/png;base64,word",
      [],
      new AbortController().signal,
    ),
  ).rejects.toThrow("vision unavailable");
  expect(recognize).not.toHaveBeenCalled();
  expect(translate).not.toHaveBeenCalled();
});

it("never silently starts local recognition when cloud translation has no key", async () => {
  saveSettings(
    { ...defaults, translationProvider: "cloud", apiKey: "" },
    false,
  );
  const recognize = vi.spyOn(ocr, "recognizeHandwriting");
  const capture = vi.fn();
  await expect(
    recognizeInkContent("language", capture, [], new AbortController().signal),
  ).rejects.toThrow();
  expect(recognize).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
});
it("discards local language output if the selected handwriting language changes while translating", async () => {
  saveSettings(
    { ...defaults, translationProvider: "local", inkLanguage: "en-US" },
    false,
  );
  vi.spyOn(ocr, "recognizeHandwriting").mockResolvedValue("hello");
  vi.spyOn(localTranslation, "translateLocally").mockImplementation(
    async () => {
      saveSettings(
        { ...defaults, translationProvider: "local", inkLanguage: "es-ES" },
        false,
      );
      return { language: "en", translation: "你好" };
    },
  );
  await expect(
    recognizeInkContent("language", vi.fn(), [], new AbortController().signal),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it.each([
  ["zh-CN", "en", "It is sunny today.", "今天是晴天。", "zh-CN"],
  ["en", "zh", "今天是晴天。", "It is sunny today.", "en"],
  ["es-ES", "en", "It is sunny today.", "Hoy hace sol.", "es-ES"],
  ["es-ES", "zh", "今天是晴天。", "Hoy hace sol.", "es-ES"],
])(
  "translates multilingual handwriting into UI target %s in one cloud image call",
  async (code, _language, _term, translation, targetLanguage) => {
    vi.spyOn(i18n, "getLanguage").mockReturnValue({
      ...i18n.getLanguage(),
      code,
    });
    saveSettings(
      { ...defaults, apiKey: "configured", translationProvider: "cloud" },
      false,
    );
    const recognize = vi.spyOn(ocr, "recognizeHandwriting");
    const model = vi.spyOn(ai, "chat").mockResolvedValue(translation);
    const result = await recognizeInkContent(
      "language",
      async () => "data:image/png;base64,sentence",
      [],
      new AbortController().signal,
    );
    expect(result).toMatchObject({
      kind: "language",
      targetLanguage,
      translation,
    });
    expect(model).toHaveBeenCalledTimes(1);
    expect(recognize).not.toHaveBeenCalled();
    expect(model.mock.calls[0][0][1].content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "text",
          text: expect.stringContaining(`"targetLanguage":"${targetLanguage}"`),
        }),
      ]),
    );
  },
);

it.each([
  ["en-US", "en", "Good morning.", "早上好", "zh-CN"],
  ["zh-Hani-CN", "zh", "早上好", "Good morning.", "en"],
])(
  "local language pen sends %s handwriting in the opposite direction",
  async (inkLanguage, language, word, translation, targetLanguage) => {
    vi.spyOn(i18n, "getLanguage").mockReturnValue({
      ...i18n.getLanguage(),
      code: targetLanguage,
    });
    saveSettings(
      { ...defaults, translationProvider: "local", inkLanguage: "auto" },
      false,
    );
    const recognize = vi
      .spyOn(ocr, "recognizeHandwriting")
      .mockResolvedValue(word);
    const translate = vi
      .spyOn(localTranslation, "translateLocally")
      .mockResolvedValue({ language, translation });
    const signal = new AbortController().signal;
    await expect(
      recognizeInkContent("language", vi.fn(), [], signal),
    ).resolves.toMatchObject({ targetLanguage, translation });
    expect(recognize.mock.calls[0][6]).toBe(inkLanguage);
    expect(translate).toHaveBeenCalledWith(
      word,
      targetLanguage,
      signal,
      inkLanguage,
    );
  },
);

it("transcribes cloud functions then builds the curve specification locally", async () => {
  saveSettings(
    { ...defaults, mathRecognition: "cloud", apiKey: "configured" },
    false,
  );
  const model = vi.spyOn(ai, "chat").mockResolvedValue(
    JSON.stringify({
      latex: String.raw`\begin{aligned}y&=x\\y&=x^{2}\end{aligned}`,
    }),
  );
  const result = await recognizeInkContent(
    "function",
    async () => "data:image/png;base64,function",
    [],
    new AbortController().signal,
  );
  expect(result).toMatchObject({
    kind: "function",
    plot: { expression: "x", compare: [expect.stringMatching(/^x\^/)] },
  });
  expect(model).toHaveBeenCalledTimes(1);
  expect(model.mock.calls[0][0][0].content).toContain("function definitions");
  expect(model.mock.calls[0][0][0].content).not.toContain("Vega");
});

it("evaluates the cloud LaTeX locally and rejects a generated answer", async () => {
  saveSettings(
    { ...defaults, mathRecognition: "cloud", apiKey: "configured" },
    false,
  );
  const model = vi
    .spyOn(ai, "chat")
    .mockResolvedValueOnce('{"latex":"1+2-(2-1)="}')
    .mockResolvedValue('{"answer":"9"}');
  const capture = async () => "data:image/png;base64,calculation";
  const signal = new AbortController().signal;
  await expect(
    recognizeInkContent("calculation", capture, [], signal),
  ).resolves.toMatchObject({
    answer: "2",
    text: "1+2-(2-1)=",
  });
  await expect(
    recognizeInkContent("calculation", capture, [], signal),
  ).rejects.toThrow();
  expect(model).toHaveBeenCalledTimes(3);
  expect(model.mock.calls[0][0][0].content).toContain("handwritten arithmetic");
});

it.each([
  [
    [
      [
        [0, 0],
        [0, 30],
      ],
      [
        [12, 15],
        [24, 15],
      ],
      [
        [18, 9],
        [18, 21],
      ],
      [
        [35, 0],
        [35, 30],
      ],
      [
        [46, 10],
        [62, 10],
      ],
      [
        [46, 18],
        [62, 18],
      ],
    ],
    undefined,
  ],
  [
    [
      [
        [22, 0],
        [22, 19],
      ],
      [
        [22, 28],
        [22, 47],
      ],
      [
        [1, 37],
        [12, 37],
      ],
      [
        [7, 31],
        [7, 43],
      ],
      [
        [1, 52],
        [34, 52],
      ],
    ],
    { mode: "column", lines: 2 },
  ],
] as const)(
  "places the locally calculated answer at the written completion mark",
  async (strokes, layout) => {
    saveSettings({ ...defaults, apiKey: "configured" }, false);
    const recognize = vi
      .spyOn(ocr, "recognizeHandwriting")
      .mockResolvedValue(layout ? "1\n+1\n----" : "1+1=");
    const calculate = vi.spyOn(computation, "calculateAsync");

    const result = await recognizeInkContent(
      "calculation",
      async () => "data:image/png;base64,calculation",
      strokes.map((stroke) => stroke.map(([x, y]) => [x, y])),
      new AbortController().signal,
    );
    if (result.kind !== "calculation") {
      throw new Error("Expected a calculation");
    }
    expect(result.layout).toEqual(layout);
    expect(calculationAnswerText(result)).toBe("2");
    expect(recognize).toHaveBeenCalledTimes(1);
    expect(calculate).toHaveBeenCalledTimes(1);
  },
);

it("uses the same quiet period for local and cloud smart pens", async () => {
  saveSettings(
    { ...defaults, mathRecognition: "cloud", translationProvider: "cloud" },
    false,
  );
  expect(inkRecognitionDelay("function")).toBe(900);
  expect(inkRecognitionDelay("calculation")).toBe(560);
  expect(inkRecognitionDelay("language")).toBe(3000);
  saveSettings({ ...defaults, translationProvider: "local" }, false);
  expect(inkRecognitionDelay("function")).toBe(900);
  expect(inkRecognitionDelay("calculation")).toBe(560);
  expect(inkRecognitionDelay("language")).toBe(3000);
});

it("isolates an unreadable region from simultaneous successful cloud transcriptions", async () => {
  saveSettings(
    { ...defaults, apiKey: "configured", mathRecognition: "cloud" },
    false,
  );
  vi.spyOn(ai, "chat")
    .mockRejectedValueOnce(new Error("unreadable"))
    .mockResolvedValueOnce('{"latex":"6+6="}');
  vi.spyOn(
    await import("./localOcr"),
    "recognizeLocalHandwriting",
  ).mockRejectedValue(new Error("unreadable"));
  const capture = async () => "data:image/png;base64,ink";
  const run = () =>
    recognizeInkContent(
      "calculation",
      capture,
      [],
      new AbortController().signal,
    );
  const results = await Promise.allSettled([run(), run()]);
  expect(results[0].status).toBe("rejected");
  expect(results[1]).toMatchObject({
    status: "fulfilled",
    value: { answer: "12" },
  });
});

it("preloads the selected language pair once and releases it on leaving the language pen", async () => {
  vi.spyOn(i18n, "getLanguage").mockReturnValue({
    ...i18n.getLanguage(),
    code: "zh-CN",
  });
  saveSettings({ ...defaults, inkLanguage: "en-US" }, false);
  const prepare = vi
    .spyOn(localTranslation, "prepareLocalTranslation")
    .mockResolvedValue(undefined);
  const release = vi
    .spyOn(localTranslation, "releaseLocalTranslation")
    .mockResolvedValue(undefined);
  const browserOcr = await import("./localOcr");
  vi.spyOn(browserOcr, "prepareLocalHandwriting").mockResolvedValue(undefined);
  try {
    prepareInkAssist("language", "board");
    prepareInkAssist("language", "board");
    expect(prepare).toHaveBeenCalledTimes(1);
    const [source, signal] = prepare.mock.calls[0];
    expect(source).toBe("en");
    expect(signal.aborted).toBe(false);
    prepareInkAssist("shape", "board");
    expect(signal.aborted).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
  } finally {
    prepareInkAssist(undefined, "board");
  }
});

it.each([true, false])(
  "prioritizes native English math ink on limited boards (%s)",
  async (limited) => {
    saveSettings({ ...defaults, mathRecognition: "local" }, false);
    vi.spyOn(startup, "boardServicesMayPrepare").mockReturnValue(true);
    vi.spyOn(digitalInk, "hasDigitalInk").mockReturnValue(true);
    vi.spyOn(digitalInk, "handwritingBudget").mockResolvedValue({
      busy: false,
      fast: false,
      limited,
    });
    const native = vi
      .spyOn(digitalInk, "prepareDigitalInk")
      .mockResolvedValue(undefined);
    const worker = vi
      .spyOn(computation, "prepareMathWorker")
      .mockImplementation(() => {});
    try {
      prepareInkAssist("calculation", "board");
      await Promise.resolve();
      expect(native).toHaveBeenCalledWith("en-US");
      expect(worker).toHaveBeenCalledTimes(limited ? 0 : 1);
      await Promise.resolve();
      expect(worker).toHaveBeenCalledTimes(1);
    } finally {
      prepareInkAssist(undefined, "board");
    }
  },
);

it("starts English ink and both math modes only after native input is quiet", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  saveSettings({ ...defaults, mathRecognition: "local" }, false);
  vi.spyOn(startup, "boardServicesMayPrepare").mockReturnValue(true);
  vi.spyOn(digitalInk, "hasDigitalInk").mockReturnValue(true);
  const check = vi
    .spyOn(digitalInk, "handwritingBudget")
    .mockResolvedValueOnce({ fast: false, busy: false })
    .mockResolvedValueOnce({ fast: false, busy: false, recentTouch: true })
    .mockResolvedValueOnce({ fast: false, busy: true })
    .mockResolvedValue({ fast: false, busy: false, limited: true });
  const native = vi
    .spyOn(digitalInk, "prepareDigitalInk")
    .mockResolvedValue(undefined);
  const worker = vi
    .spyOn(computation, "prepareMathWorker")
    .mockImplementation(() => {});
  const stop = scheduleMathPreparation();
  try {
    expect(check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(7900);
    expect(native).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1100);
    expect(native).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(native).toHaveBeenCalledWith("en-US");
    expect(worker).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(160);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(500);
    expect(worker.mock.calls).toEqual([["function"], ["calculation"]]);
    expect(native).toHaveBeenCalledTimes(1);
  } finally {
    stop?.();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("prepares math on fast devices without waiting for the model catalog", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  saveSettings({ ...defaults, mathRecognition: "local" }, false);
  vi.spyOn(startup, "boardServicesMayPrepare").mockReturnValue(true);
  vi.spyOn(digitalInk, "hasDigitalInk").mockReturnValue(true);
  vi.spyOn(digitalInk, "handwritingBudget").mockResolvedValue({
    fast: true,
    busy: false,
  });
  let complete!: () => void;
  vi.spyOn(digitalInk, "prepareDigitalInk").mockReturnValue(
    new Promise<void>((resolve) => {
      complete = resolve;
    }),
  );
  const worker = vi
    .spyOn(computation, "prepareMathWorker")
    .mockImplementation(() => {});
  const stop = scheduleMathPreparation();
  try {
    await vi.advanceTimersByTimeAsync(500);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(50);
    expect(worker.mock.calls).toEqual([["function"], ["calculation"]]);
  } finally {
    stop?.();
    complete();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("does not restart the math worker after memory pressure during native warmup", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  saveSettings({ ...defaults, mathRecognition: "local" }, false);
  vi.spyOn(startup, "boardServicesMayPrepare").mockReturnValue(true);
  vi.spyOn(digitalInk, "hasDigitalInk").mockReturnValue(true);
  vi.spyOn(digitalInk, "handwritingBudget").mockResolvedValue({
    fast: false,
    busy: false,
  });
  let complete!: () => void;
  const native = vi.spyOn(digitalInk, "prepareDigitalInk").mockReturnValue(
    new Promise<void>((resolve) => {
      complete = resolve;
    }),
  );
  const worker = vi
    .spyOn(computation, "prepareMathWorker")
    .mockImplementation(() => {});
  const stop = scheduleMathPreparation();
  try {
    await vi.advanceTimersByTimeAsync(8000);
    expect(native).toHaveBeenCalledTimes(1);
    stop?.();
    complete();
    await vi.advanceTimersByTimeAsync(5000);
    expect(worker).not.toHaveBeenCalled();
  } finally {
    stop?.();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
