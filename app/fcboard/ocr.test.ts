import { AIRequestTimeoutError } from "./aiTransport";
import { recognizeHandwriting } from "./ocr";
import { defaults, saveSettings } from "./settings";

const backend = vi.hoisted(() => ({
  cloud: vi.fn(),
  local: vi.fn(),
  native: vi.fn(),
  nativeAvailable: false,
}));
vi.mock("./digitalInk", () => ({
  hasDigitalInk: () => backend.nativeAvailable,
  recognizeDigitalInk: backend.native,
}));
vi.mock("./ai", () => ({
  chat: backend.cloud,
  parseJSON: JSON.parse,
  visualMessage: (text: string, image: string) => ({
    role: "user",
    content: [text, image],
  }),
}));
vi.mock("./localOcr", () => ({
  recognizeLocalHandwriting: backend.local,
}));

describe("explicit handwriting actions", () => {
  beforeEach(() => {
    backend.cloud.mockReset();
    backend.local.mockReset();
    backend.native.mockReset();
    backend.nativeAvailable = false;
    saveSettings({ ...defaults, apiKey: "test-key" }, false);
  });
  afterEach(() => vi.useRealTimers());
  it.each([false, true])(
    "recognizes hooked ones with native model availability set to %s",
    async (nativeAvailable) => {
      backend.nativeAvailable = nativeAvailable;
      const strokes: import("./digitalInk").InkInput = [
        [
          [18, 15],
          [24, 12],
          [33, 3],
          [33, 66],
        ],
        [
          [56, 33],
          [92, 33],
        ],
        [
          [74, 16],
          [74, 50],
        ],
        [
          [117, 66],
          [117, 3],
          [108, 12],
          [102, 15],
        ],
        [
          [138, 24],
          [174, 24],
        ],
        [
          [138, 39],
          [174, 39],
        ],
      ];
      const capture = vi.fn();
      const read = () =>
        recognizeHandwriting(
          capture,
          new AbortController().signal,
          vi.fn(),
          "math",
          undefined,
          strokes,
        );
      await expect(read()).resolves.toBe("1+1=");
      expect(capture).not.toHaveBeenCalled();
      expect(backend.native).not.toHaveBeenCalled();
      expect(backend.local).not.toHaveBeenCalled();

      strokes[3] = [
        [102, 3],
        [117, 3],
        [106, 66],
      ];
      capture.mockResolvedValue("seven");
      backend.native.mockResolvedValue(["1+7="]);
      backend.local.mockResolvedValue("1+7=");
      await expect(read()).resolves.toBe("1+7=");
      expect(
        nativeAvailable ? backend.native : backend.local,
      ).toHaveBeenCalledTimes(1);
      expect(backend.cloud).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["20", "6", "14"],
    ["11", "2", "9"],
  ])(
    "retains the written minus in %s - %s when recognition joins the digits",
    async (left, right, answer) => {
      backend.nativeAvailable = true;
      backend.native
        .mockResolvedValueOnce([`${left + right}=`])
        .mockResolvedValueOnce([left])
        .mockResolvedValueOnce([right]);
      const ink: import("./digitalInk").InkInput = [
        [
          [0, 0],
          [10, 40],
        ],
        [
          [14, 4],
          [22, 40],
        ],
        [
          [32, 19],
          [45, 17],
        ],
        [
          [54, 2],
          [65, 42],
        ],
        [
          [74, 15],
          [94, 14],
        ],
        [
          [74, 24],
          [94, 23],
        ],
      ];
      const expression = await recognizeHandwriting(
        vi.fn(),
        new AbortController().signal,
        vi.fn(),
        "math",
        () => true,
        ink,
        "en-US",
        true,
      );
      expect(expression).toBe(`${left}-${right}=`);
      const { calculateAsync } = await import("./mathComputation");
      expect(await calculateAsync(expression)).toBe(answer);
      expect(backend.cloud).not.toHaveBeenCalled();
    },
  );
  it("prefers structural math over a plausible flattened native answer", async () => {
    backend.nativeAvailable = true;
    backend.native
      .mockResolvedValueOnce(["12"])
      .mockResolvedValueOnce(["1"])
      .mockResolvedValueOnce(["2"]);
    const capture = vi.fn();
    const strokes: import("./digitalInk").InkInput = [
      [
        [20, 10],
        [35, 35],
      ],
      [
        [10, 45],
        [55, 45],
      ],
      [
        [20, 55],
        [35, 80],
      ],
    ];
    const validate = vi.fn(
      async (text: string) => text === String.raw`\frac{1}{2}`,
    );
    expect(
      await recognizeHandwriting(
        capture,
        new AbortController().signal,
        vi.fn(),
        "math",
        validate,
        strokes,
      ),
    ).toBe(String.raw`\frac{1}{2}`);
    expect(backend.native.mock.calls.map(([ink]) => ink)).toEqual([
      strokes,
      [strokes[0]],
      [strokes[2]],
    ]);
    expect(capture).not.toHaveBeenCalled();
    expect(backend.local).not.toHaveBeenCalled();
    expect(backend.cloud).not.toHaveBeenCalled();
    expect(validate).toHaveBeenCalledTimes(1);
  });
  it("uses only configured cloud vision for exact fraction LaTeX", async () => {
    backend.nativeAvailable = true;
    saveSettings(
      { ...defaults, mathRecognition: "cloud", apiKey: "test-key" },
      false,
    );
    backend.cloud.mockResolvedValue(
      JSON.stringify({ latex: String.raw`\frac{1}{2}` }),
    );
    const strokes: import("./digitalInk").InkInput = [
      [
        [20, 10],
        [35, 35],
      ],
      [
        [10, 45],
        [55, 45],
      ],
      [
        [20, 55],
        [35, 80],
      ],
    ];
    expect(
      await recognizeHandwriting(
        "selected-ink",
        new AbortController().signal,
        vi.fn(),
        "math",
        undefined,
        strokes,
      ),
    ).toBe(String.raw`\frac{1}{2}`);
    expect(backend.native).not.toHaveBeenCalled();
    expect(backend.local).not.toHaveBeenCalled();
    const prompt = backend.cloud.mock.calls[0][0][0].content;
    expect(prompt).toContain('{"latex":"..."}');
    expect(prompt).toContain("Do not solve");
    expect(prompt).toContain("a vertical fraction");
    expect(prompt).toContain("handwritten ÷");
    expect(prompt).toContain("parameters");
  });
  it("rereads the same image if the first cloud transcription is invalid", async () => {
    saveSettings(
      { ...defaults, apiKey: "test-key", mathRecognition: "cloud" },
      false,
    );
    backend.cloud
      .mockResolvedValueOnce("invalid JSON")
      .mockResolvedValueOnce(JSON.stringify({ latex: "1+1-(2+5)=" }));
    const capture = vi.fn().mockResolvedValue("selected-ink");
    await expect(
      recognizeHandwriting(
        capture,
        new AbortController().signal,
        vi.fn(),
        "math",
      ),
    ).resolves.toBe("1+1-(2+5)=");
    expect(capture).toHaveBeenCalledTimes(1);
    expect(backend.cloud).toHaveBeenCalledTimes(2);
    expect(backend.cloud.mock.calls[1][0][1].content).toEqual([
      expect.stringContaining("Read the ink again"),
      "selected-ink",
    ]);
  });
  it.each([
    [String.raw`{"latex":"50\%+2="}`, String.raw`50\%+2=`],
    [
      String.raw`{"latex":"\frac{1}{2}\,\times 8"}`,
      String.raw`\frac{1}{2}\,\times 8`,
    ],
    [
      String.raw`{"latex":"\lim_{x\to0}\frac{\sin(x)}{x}"}`,
      String.raw`\lim_{x\to0}\frac{\sin(x)}{x}`,
    ],
    ...[
      String.raw`\begin{aligned}y=x^2\\y=\theta x\end{aligned}`,
      "1\n+2\n----",
      "y=\u03b1x",
    ].map((latex) => [JSON.stringify({ latex }), latex]),
    [String.raw`{"latex":"y=\u03b1x"}`, "y=\u03b1x"],
  ])(
    "recovers or preserves the JSON encoding of handwritten math %s",
    async (raw, latex) => {
      saveSettings(
        { ...defaults, apiKey: "test-key", mathRecognition: "cloud" },
        false,
      );
      backend.cloud.mockResolvedValue(raw);
      await expect(
        recognizeHandwriting(
          "selected-ink",
          new AbortController().signal,
          vi.fn(),
          "math",
        ),
      ).resolves.toBe(latex);
      expect(backend.cloud).toHaveBeenCalledTimes(1);
    },
  );
  it("retries a timed-out vision request once without recapturing the handwriting", async () => {
    saveSettings(
      { ...defaults, apiKey: "test-key", mathRecognition: "cloud" },
      false,
    );
    backend.cloud
      .mockRejectedValueOnce(new AIRequestTimeoutError())
      .mockResolvedValueOnce(JSON.stringify({ latex: "16-7=" }));
    const capture = vi.fn().mockResolvedValue("selected-ink");
    const { calculateAsync } = await import("./mathComputation");
    const input = await recognizeHandwriting(
      capture,
      new AbortController().signal,
      vi.fn(),
      "math",
    );
    await expect(calculateAsync(input)).resolves.toBe("9");
    expect(capture).toHaveBeenCalledTimes(1);
    expect(backend.cloud).toHaveBeenCalledTimes(2);
  });
  it("keeps division dots out of the text recognizer's plausible minus shortcut", async () => {
    backend.nativeAvailable = true;
    backend.native.mockResolvedValue([String.raw`12\div3`]);
    const strokes: import("./digitalInk").InkInput = [
      [
        [10, 10],
        [25, 50],
      ],
      [
        [45, 30],
        [65, 30],
      ],
      [[55, 22]],
      [[55, 38]],
      [
        [85, 10],
        [100, 50],
      ],
    ];
    const capture = vi.fn();
    await expect(
      recognizeHandwriting(
        capture,
        new AbortController().signal,
        vi.fn(),
        "math",
        undefined,
        strokes,
      ),
    ).resolves.toBe(String.raw`12\div3`);
    expect(backend.native).toHaveBeenCalledTimes(1);
    expect(backend.local).not.toHaveBeenCalled();
    expect(backend.cloud).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });
  it("recovers a dotted division as a slash when the math model reads it as minus", async () => {
    backend.nativeAvailable = true;
    backend.native.mockResolvedValue(["12-3", "12/3"]);
    const strokes: import("./digitalInk").InkInput = [
      [
        [10, 10],
        [25, 50],
      ],
      [
        [45, 30],
        [65, 30],
      ],
      [[55, 22]],
      [[55, 38]],
      [
        [85, 10],
        [100, 50],
      ],
    ];
    await expect(
      recognizeHandwriting(
        "",
        new AbortController().signal,
        vi.fn(),
        "math",
        undefined,
        strokes,
      ),
    ).resolves.toBe("12/3");
    expect(backend.native).toHaveBeenCalledTimes(1);
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("reads verified division operands separately when neither whole-expression model sees the operator", async () => {
    backend.nativeAvailable = true;
    backend.native
      .mockResolvedValueOnce(["123"])
      .mockResolvedValueOnce(["12"])
      .mockResolvedValueOnce(["3"]);
    const strokes: import("./digitalInk").InkInput = [
      [
        [10, 10],
        [25, 50],
      ],
      [
        [45, 30],
        [65, 30],
      ],
      [[55, 22]],
      [[55, 38]],
      [
        [85, 10],
        [100, 50],
      ],
    ];
    const signal = new AbortController().signal;
    await expect(
      recognizeHandwriting("", signal, vi.fn(), "math", undefined, strokes),
    ).resolves.toBe("12/3");
    expect(backend.native).toHaveBeenNthCalledWith(
      2,
      [strokes[0]],
      signal,
      "math",
      undefined,
    );
    expect(backend.native).toHaveBeenNthCalledWith(
      3,
      [strokes[4]],
      signal,
      "math",
      undefined,
    );
    expect(backend.cloud).not.toHaveBeenCalled();
  });

  it("rejects a vertical column when native rows lack an explicit operator", async () => {
    backend.native.mockResolvedValue(["11"]);
    backend.nativeAvailable = true;
    const strokes: import("./digitalInk").InkInput = [
      [
        [20, 10],
        [30, 40],
      ],
      [
        [20, 65],
        [30, 95],
      ],
      [
        [0, 105],
        [70, 105],
      ],
    ];
    const capture = vi.fn();
    await expect(
      recognizeHandwriting(
        capture,
        new AbortController().signal,
        vi.fn(),
        "math",
        undefined,
        strokes,
      ),
    ).rejects.toThrow();
    expect(backend.native).toHaveBeenCalledTimes(3);
    expect(backend.local).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
  });
  it("removes only the terminal equals strokes and recovers a missing raised operand", async () => {
    const ink: import("./digitalInk").InkInput = [
      [
        [10, 30],
        [25, 70],
      ],
      [
        [30, 12],
        [40, 30],
      ],
      [
        [65, 38],
        [85, 38],
      ],
      [
        [65, 45],
        [85, 45],
      ],
    ];
    backend.nativeAvailable = true;
    backend.native
      .mockResolvedValueOnce(["12="])
      .mockResolvedValueOnce(["1"])
      .mockResolvedValueOnce(["2"]);
    const signal = new AbortController().signal;
    expect(
      await recognizeHandwriting(
        vi.fn(),
        signal,
        vi.fn(),
        "math",
        undefined,
        ink,
      ),
    ).toBe("1^{2}=");
    expect(backend.native.mock.calls.map(([part]) => part)).toEqual([
      ink,
      [ink[0]],
      [ink[1]],
    ]);
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("reconstructs a handwritten function from a separately read raised exponent", async () => {
    const ink: import("./digitalInk").InkInput = [
      [
        [10, 30],
        [25, 70],
      ],
      [
        [30, 12],
        [40, 30],
      ],
    ];
    backend.nativeAvailable = true;
    backend.native
      .mockResolvedValueOnce(["y=x2"])
      .mockResolvedValueOnce(["y=x"])
      .mockResolvedValueOnce(["2"]);
    const { recognizeInkContent } = await import("./inkRecognition");
    const result = await recognizeInkContent(
      "function",
      vi.fn(),
      ink,
      new AbortController().signal,
    );
    expect(result).toMatchObject({ kind: "function", text: "y=x^{2}" });
    expect(backend.native).toHaveBeenCalledTimes(3);
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("keeps the handwritten equals sign when the English ink recognizer drops it", async () => {
    const ink: import("./digitalInk").InkInput = [
      [
        [10, 12],
        [18, 28],
        [30, 12],
        [18, 53],
      ],
      [
        [43, 25],
        [64, 25],
      ],
      [
        [43, 34],
        [64, 34],
      ],
      [
        [80, 12],
        [103, 43],
      ],
      [
        [103, 12],
        [80, 43],
      ],
    ];
    backend.nativeAvailable = true;
    backend.native
      .mockResolvedValueOnce(["x", "y-x"])
      .mockResolvedValueOnce(["y"])
      .mockResolvedValueOnce(["x"]);
    const { recognizeInkContent } = await import("./inkRecognition");
    expect(
      await recognizeInkContent(
        "function",
        vi.fn(),
        ink,
        new AbortController().signal,
      ),
    ).toMatchObject({
      kind: "function",
      text: "y=x",
      plot: { expression: "x" },
    });
    expect(backend.native.mock.calls.map(([part]) => part)).toEqual([
      ink,
      ink.slice(0, 1),
      ink.slice(3),
    ]);
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("uses the device's handwritten inverse-trig candidate", async () => {
    backend.nativeAvailable = true;
    backend.native.mockResolvedValue(["arcsin(x)"]);
    const { recognizeInkContent } = await import("./inkRecognition");
    expect(
      await recognizeInkContent(
        "function",
        vi.fn(),
        [
          [
            [0, 0],
            [10, 30],
          ],
        ],
        new AbortController().signal,
      ),
    ).toMatchObject({ kind: "function", text: "arcsin(x)" });
  });
  it.each(["| + |", "| + 1", "| + l"])(
    "calculates the ambiguous handwritten sum candidate %s",
    async (candidate) => {
      backend.nativeAvailable = true;
      backend.native.mockResolvedValue([candidate]);
      const { recognizeInkContent } = await import("./inkRecognition");
      const strokes: import("./digitalInk").InkInput = [
        [
          [0, 0],
          [0, 80],
        ],
        [
          [30, 40],
          [70, 40],
        ],
        [
          [50, 20],
          [50, 60],
        ],
        [
          [100, 0],
          [100, 80],
        ],
      ];
      await expect(
        recognizeInkContent(
          "calculation",
          vi.fn(),
          strokes,
          new AbortController().signal,
        ),
      ).resolves.toMatchObject({ text: "1+1", answer: "2" });
    },
  );
  it.each([false, true])(
    "positions native vertical results below the rule (retry: %s)",
    async (retry) => {
      saveSettings({ ...defaults, apiKey: "key" }, false);
      backend.cloud.mockResolvedValue("1+1");
      backend.nativeAvailable = true;
      backend.native
        .mockResolvedValueOnce(["1"])
        .mockResolvedValueOnce(retry ? ["unreadable"] : ["+ 1"])
        .mockResolvedValueOnce(["1\n+1\n-----"]);
      const { recognizeInkContent } = await import("./inkRecognition");
      const ink: import("./digitalInk").InkInput = [
        [
          [20, 10],
          [30, 40],
        ],
        [
          [20, 65],
          [30, 95],
        ],
        [
          [3, 78],
          [16, 78],
        ],
        [
          [9, 73],
          [9, 83],
        ],
        [
          [0, 105],
          [70, 105],
        ],
      ];
      expect(
        await recognizeInkContent(
          "calculation",
          async () => "image",
          ink,
          new AbortController().signal,
        ),
      ).toMatchObject({
        kind: "calculation",
        answer: "2",
        layout: { mode: "column", lines: 2 },
      });
      expect(backend.native).toHaveBeenCalledTimes(retry ? 3 : 2);
    },
  );
  it("recovers a standalone square root locally when the whole model drops its roof and hook", async () => {
    const ink: import("./digitalInk").InkInput = [
      [
        [5, 28],
        [10, 32],
        [14, 42],
        [22, 10],
        [55, 10],
      ],
      [
        [30, 23],
        [35, 18],
        [35, 42],
      ],
    ];
    backend.nativeAvailable = true;
    backend.native.mockResolvedValue(["1"]);
    saveSettings({ ...defaults, apiKey: "" }, false);
    expect(
      await recognizeHandwriting(
        "image",
        new AbortController().signal,
        vi.fn(),
        "math",
        undefined,
        ink,
      ),
    ).toBe(String.raw`\sqrt{1}`);
    expect(backend.native.mock.calls.map(([strokes]) => strokes)).toEqual([
      ink,
      [ink[1]],
    ]);
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it.each(["+2", "-2", "×2", "÷2"])(
    "preserves vertical operand rows in cloud mode for %s",
    async (row) => {
      const ink: import("./digitalInk").InkInput = [
        [
          [20, 10],
          [30, 40],
        ],
        [
          [20, 65],
          [30, 95],
        ],
        [
          [3, 78],
          [16, 78],
        ],
        [
          [0, 105],
          [70, 105],
        ],
      ];
      saveSettings(
        { ...defaults, apiKey: "key", mathRecognition: "cloud" },
        false,
      );
      const transcription = `4\n${row}\n----`;
      backend.cloud.mockResolvedValue(JSON.stringify({ latex: transcription }));
      expect(
        await recognizeHandwriting(
          "image",
          new AbortController().signal,
          vi.fn(),
          "math",
          undefined,
          ink,
        ),
      ).toBe(transcription);
    },
  );
  it("passes the alphabet surface's English context to bundled Digital Ink without rasterizing", async () => {
    backend.nativeAvailable = true;
    backend.native.mockResolvedValue(["Hello"]);
    saveSettings({ ...defaults, inkLanguage: "zh-Hani-CN" }, false);
    const capture = vi.fn();
    const strokes: import("./digitalInk").InkInput = [
      [
        [10, 20],
        [30, 40],
      ],
    ];
    expect(
      await recognizeHandwriting(
        capture,
        new AbortController().signal,
        vi.fn(),
        "text",
        undefined,
        strokes,
        "en-US",
      ),
    ).toBe("Hello");
    expect(backend.native.mock.calls[0][3]).toBe("en-US");
    expect(capture).not.toHaveBeenCalled();
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("finishes local math OCR without starting a cloud competitor", async () => {
    backend.cloud.mockResolvedValue("1+1=");
    backend.local.mockResolvedValue("1+1=");
    const result = await recognizeHandwriting(
      "selection",
      new AbortController().signal,
      vi.fn(),
      "math",
    );
    expect(result).toBe("1+1=");
    expect(backend.cloud).not.toHaveBeenCalled();
    expect(backend.local).toHaveBeenCalledTimes(1);
  });
  it("reports a cloud network error without starting local recognition", async () => {
    saveSettings(
      { ...defaults, apiKey: "test-key", mathRecognition: "cloud" },
      false,
    );
    backend.cloud.mockRejectedValue(new Error("network"));
    await expect(
      recognizeHandwriting(
        "selection",
        new AbortController().signal,
        vi.fn(),
        "math",
      ),
    ).rejects.toThrow("network");
    expect(backend.local).not.toHaveBeenCalled();
  });
  it("reports an unreadable local candidate without uploading it", async () => {
    backend.local.mockResolvedValue("illegible");
    await expect(
      recognizeHandwriting(
        "selection",
        new AbortController().signal,
        vi.fn(),
        "math",
        (text) => text === "1+1=",
      ),
    ).rejects.toThrow();
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("uses only local OCR without a key or in explicit offline mode", async () => {
    saveSettings({ ...defaults, apiKey: "" }, false);
    backend.local.mockResolvedValue("1+1=");
    await recognizeHandwriting(
      "selection",
      new AbortController().signal,
      vi.fn(),
    );
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("uses the original strokes for the ranked handwriting fallback without a screenshot", async () => {
    backend.nativeAvailable = true;
    backend.native.mockResolvedValue(["1+1=", "illegible"]);
    const capture = vi.fn();
    const strokes: [number, number][][] = [
      [
        [10, 10],
        [10, 40],
      ],
    ];
    expect(
      await recognizeHandwriting(
        capture,
        new AbortController().signal,
        vi.fn(),
        "math",
        (text) => text === "1+1=",
        strokes,
      ),
    ).toBe("1+1=");
    expect(backend.native.mock.calls[0][0]).toBe(strokes);
    expect(capture).not.toHaveBeenCalled();
    expect(backend.local).not.toHaveBeenCalled();
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("accepts a later ranked native candidate without starting the larger formula model", async () => {
    backend.nativeAvailable = true;
    backend.native.mockResolvedValue(["ll+ll=", "11+11=", "11+1="]);
    const capture = vi.fn();
    const result = await recognizeHandwriting(
      capture,
      new AbortController().signal,
      vi.fn(),
      "math",
      (text) => text === "11+11=",
      [
        [
          [10, 10],
          [20, 20],
        ],
      ],
    );
    expect(result).toBe("11+11=");
    expect(capture).not.toHaveBeenCalled();
    expect(backend.local).not.toHaveBeenCalled();
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("returns the first recognized text directly", async () => {
    backend.nativeAvailable = true;
    backend.native.mockResolvedValue(["你好", "你号"]);
    const capture = vi.fn();
    expect(
      await recognizeHandwriting(
        capture,
        new AbortController().signal,
        vi.fn(),
        "text",
        undefined,
        [
          [
            [0, 0],
            [10, 20],
          ],
        ],
      ),
    ).toBe("你好");
    expect(capture).not.toHaveBeenCalled();
  });
  it("reports native text failure without starting the browser raster model", async () => {
    backend.nativeAvailable = true;
    backend.native.mockRejectedValue(new Error("native failure"));
    saveSettings({ ...defaults, apiKey: "" }, false);
    await expect(
      recognizeHandwriting(
        vi.fn(),
        new AbortController().signal,
        vi.fn(),
        "text",
        undefined,
        [[[0, 0]]],
      ),
    ).rejects.toThrow("native failure");
    expect(backend.local).not.toHaveBeenCalled();
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("keeps the missing-language-pack flow local in automatic mode without sending a screenshot to another recognizer", async () => {
    backend.nativeAvailable = true;
    const failure = Object.assign(new Error("Language pack required"), {
      code: "HANDWRITING_MODEL_REQUIRED",
    });
    backend.native.mockRejectedValue(failure);
    const capture = vi.fn();
    await expect(
      recognizeHandwriting(
        capture,
        new AbortController().signal,
        vi.fn(),
        "text",
        undefined,
        [[[0, 0]]],
      ),
    ).rejects.toBe(failure);
    expect(capture).not.toHaveBeenCalled();
    expect(backend.local).not.toHaveBeenCalled();
    expect(backend.cloud).not.toHaveBeenCalled();
  });
  it("preserves native ranking when more than one complete math candidate is valid", async () => {
    backend.nativeAvailable = true;
    backend.native.mockResolvedValue(["11+11=", "1+1="]);
    saveSettings({ ...defaults }, false);
    await expect(
      recognizeHandwriting(
        "image",
        new AbortController().signal,
        vi.fn(),
        "math",
        (text) => text === "1+1=" || text === "11+11=",
        [[[0, 0]]],
      ),
    ).resolves.toBe("11+11=");
    expect(backend.cloud).not.toHaveBeenCalled();
  });
});

it("never loads PaddleOCR after an Android handwriting failure", async () => {
  vi.clearAllMocks();
  backend.nativeAvailable = true;
  backend.native.mockRejectedValue(new Error("native unavailable"));
  saveSettings({ ...defaults, apiKey: "" }, false);
  await expect(
    recognizeHandwriting(
      vi.fn(),
      new AbortController().signal,
      vi.fn(),
      "text",
      undefined,
      [
        [
          [0, 0],
          [10, 20],
        ],
      ],
    ),
  ).rejects.toThrow("native unavailable");
  expect(backend.local).not.toHaveBeenCalled();
  expect(backend.cloud).not.toHaveBeenCalled();
});

it("recognizes a completed vertical sum by native operand rows without capturing an image or loading the math model", async () => {
  vi.clearAllMocks();
  backend.nativeAvailable = true;
  backend.native
    .mockReset()
    .mockResolvedValueOnce(["1"])
    .mockResolvedValueOnce(["3"]);
  saveSettings({ ...defaults, apiKey: "" }, false);
  const capture = vi.fn();
  const strokes: import("./digitalInk").InkInput = [
    [
      [25, 10],
      [29, 20],
    ],
    [
      [25, 35],
      [30, 65],
    ],
    [
      [3, 50],
      [13, 50],
    ],
    [
      [8, 45],
      [8, 55],
    ],
    [
      [0, 75],
      [50, 75],
    ],
  ];
  const accepted = vi.fn(async (text: string) => text === "1\n+3");
  expect(
    await recognizeHandwriting(
      capture,
      new AbortController().signal,
      vi.fn(),
      "math",
      accepted,
      strokes,
    ),
  ).toBe("1\n+3");
  expect(backend.native).toHaveBeenCalledTimes(2);
  expect(backend.native.mock.calls[0][0]).toEqual([strokes[0]]);
  expect(backend.native.mock.calls[1][0]).toEqual([strokes[1]]);
  expect(capture).not.toHaveBeenCalled();
  expect(backend.cloud).not.toHaveBeenCalled();
  expect(accepted).toHaveBeenCalledTimes(1);
});

it.each(["calculation", "function"] as const)(
  "keeps native %s recognition fast and independent after an invalid result",
  async (mode) => {
    saveSettings({ ...defaults, apiKey: "" }, false);
    backend.native.mockReset();
    backend.nativeAvailable = true;
    const strokes: import("./digitalInk").InkInput = [
      [
        [20, 20],
        [27, 48],
        [35, 37],
        [40, 100],
      ],
      [
        [65, 60],
        [105, 60],
      ],
      [
        [85, 40],
        [85, 80],
      ],
      [
        [145, 20],
        [158, 42],
        [166, 84],
        [149, 100],
      ],
    ];
    const { recognizeInkContent } = await import("./inkRecognition");
    backend.native.mockResolvedValueOnce(["unreadable"]);
    backend.native.mockResolvedValue([]);
    await expect(
      recognizeInkContent(mode, vi.fn(), strokes, new AbortController().signal),
    ).rejects.toThrow();
    backend.native
      .mockResolvedValueOnce([mode === "calculation" ? "1+1" : "y=x"])
      .mockResolvedValueOnce([mode === "calculation" ? "3-1" : "y=2*x"]);
    const results = await Promise.all(
      [0, 1].map((index) =>
        recognizeInkContent(
          mode,
          vi.fn(),
          mode === "calculation" && index
            ? strokes.filter((_, i) => i !== 2)
            : strokes,
          new AbortController().signal,
        ),
      ),
    );
    if (mode === "calculation") {
      expect(results).toMatchObject([{ answer: "2" }, { answer: "2" }]);
    } else {
      expect(results).toMatchObject([
        { plot: { expression: "x" } },
        { plot: { expression: "2*x" } },
      ]);
    }
    expect(backend.cloud).not.toHaveBeenCalled();
  },
);
