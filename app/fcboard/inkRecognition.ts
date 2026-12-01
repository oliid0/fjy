import { getLanguage, t } from "@fcboard/fcboard/i18n";

import { chat, parseJSON, visualMessage } from "./ai";
import { recognizeHandwriting } from "./ocr";
import { localFunctionResult, recognizeMath } from "./mathRecognition";
import { prepareCalculation } from "./math";
import { currentSettings } from "./settings";
import { explainLanguage, translateLanguageImage } from "./languageStudy";
import { columnCalculation } from "./columnCalculation";
import {
  calculationInk,
  columnInkRows,
  numericSumCandidate,
} from "./calculationInk";
import { fitInkShape, isShapeClosed } from "./shapeRecognition";
import { hasDigitalInk, recognizeNativeInk } from "./digitalInk";

import type { RecognizedShape } from "./shapeRecognition";

import type { LanguageStudy } from "./languageStudy";

import type { InkInput } from "./digitalInk";
import type { MathResult } from "./mathRecognition";

export type InkAssistMode =
  | "text"
  | "shape"
  | "magic"
  | "function"
  | "language"
  | "calculation";
export const inkAssistMode = (value: unknown): InkAssistMode | undefined =>
  ["text", "shape", "magic", "function", "calculation", "language"].includes(
    String(value),
  )
    ? (value as InkAssistMode)
    : undefined;
export type InkRecognitionResult =
  | { kind: "text"; text: string }
  | {
      kind: "language";
      text?: string;
      study?: LanguageStudy;
      translation: string;
      targetLanguage: string;
    }
  | RecognizedShape
  | (Extract<MathResult, { kind: "function" }> & { text: string })
  | (Omit<Extract<MathResult, { kind: "calculation" }>, "expression"> & {
      expression?: string;
      text?: string;
    });

/** The source owns its equals sign; never synthesize another one. */
export const calculationAnswerText = (
  result: Extract<InkRecognitionResult, { kind: "calculation" }>,
) => result.answer.replace(/^[=＝]+\s*/, "");

export const inkRecognitionDelay = (mode: InkAssistMode, strokes: InkInput) => {
  if (mode === "calculation" && calculationInk(strokes).complete) {
    return 0;
  }
  const settings = currentSettings();
  if (
    ((mode === "function" || mode === "calculation") &&
      settings.mathTranscription === "cloud") ||
    (mode === "language" && settings.translationProvider === "cloud")
  ) {
    // Briefly coalesce the last character's strokes, then send one request.
    return 250;
  }
  return mode === "function" || mode === "calculation"
    ? 350
    : mode === "magic"
    ? 1600
    : mode === "shape"
    ? 450
    : mode === "language"
    ? 350
    : 700;
};

/** Let local inference use the first half of the whole-expression pause. */
export const settleInkRecognition = async (
  mode: InkAssistMode,
  since: number,
  signal: AbortSignal,
  strokes: InkInput = [],
) => {
  signal.throwIfAborted();
  const remaining =
    (mode === "function" || mode === "calculation") &&
    currentSettings().mathTranscription === "local" &&
    !(mode === "calculation" && calculationInk(strokes).complete)
      ? 700 - (Date.now() - since)
      : 0;
  if (remaining <= 0) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException("Handwriting changed", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, remaining);
    signal.addEventListener("abort", abort, { once: true });
  });
};

/** Both visible surfaces share the selected recognition provider and placement rules. */
export async function recognizeInkContent(
  mode: Exclude<InkAssistMode, "magic">,
  capture: () => Promise<string>,
  strokes: InkInput,
  signal: AbortSignal,
  languageHint?: string,
  writingArea?: { width: number; height: number },
): Promise<InkRecognitionResult> {
  const settings = currentSettings();
  const cloudMath = async (
    mode: "function" | "calculation",
  ): Promise<InkRecognitionResult> => {
    signal.throwIfAborted();
    const assertProvider = () => {
      signal.throwIfAborted();
      const active = currentSettings();
      if (
        active.mathTranscription !== settings.mathTranscription ||
        active.apiKey !== settings.apiKey ||
        active.endpoint !== settings.endpoint ||
        active.ocrModel !== settings.ocrModel ||
        active.model !== settings.model
      ) {
        throw new DOMException("Math provider changed", "AbortError");
      }
    };
    assertProvider();
    const image = await capture();
    assertProvider();
    if (!image.startsWith("data:image/")) {
      throw new Error(t("fcboard.no_content_recognized_select_the_area_again"));
    }
    const rows = mode === "calculation" ? columnInkRows(strokes) : undefined;
    const output = (
      await chat(
        [
          {
            role: "system",
            content:
              mode === "function"
                ? "Read every handwritten function from the image. Return only its complete LaTeX equation or inequality, one per line. Preserve the left side, relation, variables, signs, numbers, exponents, numerator, denominator, and grouping exactly as written. If any symbol is unreadable or incomplete, return only ∅. Never return a guessed character or a question-mark placeholder. Do not solve, simplify, plot, explain, or use Markdown."
                : "Compute the actual calculation directly from this screenshot, including complex expressions, equations, fractions, trigonometry, logarithms and two-dimensional column layouts. Return only the final answer as plain text and Unicode mathematical notation. Do not return the original expression, a leading equals sign, an explanation, an OCR transcript, JSON or Markdown. For equations return solved variable assignments. If unreadable or incomplete return ∅.",
          },
          visualMessage(
            mode === "function"
              ? "Transcribe the handwritten graph expression."
              : rows
              ? "The ink has a bottom answer bar. Read the operand rows above it and their written operators."
              : "Read the written expression and return its result.",
            image,
          ),
        ],
        signal,
        settings,
        {
          maxTokens: mode === "calculation" ? 512 : 2048,
          timeoutMs: 20000,

          quickVision: true,
        },
      )
    ).trim();
    assertProvider();
    if (mode === "function") {
      return { ...localFunctionResult(output), text: output };
    }
    if (!output || output === "∅" || output.length > 2000) {
      throw new Error(t("fcboard.no_content_recognized_select_the_area_again"));
    }
    return {
      kind: "calculation",
      answer: output.replace(/^[=＝]+\s*/, ""),
      ...(rows ? { layout: { mode: "column", lines: rows.length } } : {}),
    };
  };
  const mathPen = mode === "function" || mode === "calculation";
  if (
    mathPen &&
    settings.mathTranscription === "cloud" &&
    settings.apiKey.trim()
  ) {
    return cloudMath(mode);
  }
  if (
    mode === "text" ||
    mode === "language" ||
    mode === "function" ||
    mode === "calculation"
  ) {
    const targetLanguage = getLanguage().code;
    const languageConfiguration = () => {
      const settings = currentSettings();
      return JSON.stringify([
        getLanguage().code,
        settings.inkLanguage,
        settings.translationProvider,
        ...(settings.translationProvider === "cloud"
          ? [
              settings.endpoint,
              settings.apiKey,
              settings.ocrModel,
              settings.model,
            ]
          : []),
      ]);
    };
    const languageStamp = languageConfiguration();
    const assertLanguageCurrent = () => {
      signal.throwIfAborted();
      if (languageStamp !== languageConfiguration()) {
        throw new DOMException("Language changed", "AbortError");
      }
    };
    if (
      mode === "language" &&
      currentSettings().translationProvider === "cloud"
    ) {
      if (!currentSettings().apiKey.trim()) {
        throw new Error(
          t(
            "fcboard.set_an_api_key_and_a_vision_model_or_endpoint_id_in_ai_settings",
          ),
        );
      }
      const image = await capture();
      assertLanguageCurrent();
      const translation = await translateLanguageImage(
        image,
        signal,
        targetLanguage,
      );
      assertLanguageCurrent();
      return {
        kind: "language",
        translation,
        targetLanguage,
      };
    }
    const results = new Map<string, MathResult>();
    const sourceLanguage =
      languageHint ||
      (mode === "language" && settings.inkLanguage !== "auto"
        ? settings.inkLanguage
        : undefined);
    const recognitionOptions: [
      language?: string,
      localOnly?: boolean,
      writingArea?: { width: number; height: number },
    ] =
      mode === "language" || mode === "function" || mode === "calculation"
        ? writingArea
          ? [sourceLanguage, true, writingArea]
          : [sourceLanguage, true]
        : languageHint
        ? [languageHint]
        : [];
    let transcription: string;
    try {
      transcription = await recognizeHandwriting(
        capture,
        signal,
        () => {},
        mode === "text" || mode === "language" ? "text" : "math",
        mode === "text" || mode === "language"
          ? undefined
          : async (candidate) => {
              try {
                if (mode === "calculation") {
                  candidate = numericSumCandidate(strokes, candidate);
                  const latex = /\\[A-Za-z]+/.test(candidate);
                  const parsed = latex
                    ? undefined
                    : prepareCalculation(candidate);
                  // A partial or truncated numeral is not a complete automatic
                  // calculation. Let OCR try its configured fallback instead of
                  // confidently writing that same numeral as the answer.
                  if (
                    parsed?.node?.type === "ConstantNode" &&
                    !/[=＝]/.test(candidate)
                  ) {
                    return false;
                  }
                }
                results.set(
                  candidate,
                  await recognizeMath(candidate, mode, signal),
                );
                return true;
              } catch {
                return false;
              }
            },
        strokes,
        ...recognitionOptions,
      );
    } catch (error) {
      signal.throwIfAborted();
      if (
        !mathPen ||
        !settings.apiKey.trim() ||
        (error as Error)?.name === "AbortError"
      ) {
        throw error;
      }
      return cloudMath(mode);
    }
    signal.throwIfAborted();
    const text =
      mode === "calculation"
        ? numericSumCandidate(strokes, transcription)
        : transcription;
    if (!text.trim() || text.length > 4000) {
      throw new Error("Invalid handwriting result");
    }
    if (mode === "text") {
      return { kind: "text", text };
    }
    if (mode === "language") {
      assertLanguageCurrent();
      const source =
        sourceLanguage?.split("-")[0] ||
        (/[\u3400-\u9fff]/.test(text)
          ? "zh"
          : /^\p{ASCII}+$/u.test(text)
          ? "en"
          : undefined);
      const translationTarget =
        source === targetLanguage.split("-")[0] &&
        (source === "zh" || source === "en")
          ? source === "zh"
            ? "en"
            : "zh"
          : targetLanguage;
      const study = await explainLanguage(
        text,
        signal,
        translationTarget,
        undefined,
        false,
        sourceLanguage,
      );
      assertLanguageCurrent();
      return {
        kind: "language",
        text,
        study,
        translation: study.translation,
        targetLanguage: translationTarget,
      };
    }
    return {
      ...(results.get(text) || (await recognizeMath(text, mode, signal))),
      text,
      ...(mode === "calculation"
        ? { layout: columnCalculation(strokes, text) }
        : {}),
    };
  }
  if (mode === "shape") {
    const local = fitInkShape(strokes);
    if (local) {
      return local;
    }
    if (strokes.length && !isShapeClosed(strokes)) {
      throw new Error("Shape incomplete");
    }
    if (hasDigitalInk()) {
      try {
        const result = await recognizeNativeInk(
          {
            strokes,
            language: "zxx-Zsym-x-shapes",
          },
          signal,
        );
        signal.throwIfAborted();
        const shape = result.candidates[0]?.toLowerCase();
        // This branch only handles closed contours. A four-class model can
        // still label an unsupported polygon ARROW; its nearby endpoints
        // cannot define a shaft and must never collapse into a tiny arrow.
        if (["rectangle", "ellipse", "triangle"].includes(shape)) {
          return { kind: "shape", shape: shape as RecognizedShape["shape"] };
        }
      } catch {
        signal.throwIfAborted();
      }
    }
  }
  if (
    mode === "shape" &&
    (currentSettings().ocr === "local" || !currentSettings().apiKey.trim())
  ) {
    throw new Error("No local shape match; keep the original ink");
  }
  const image = await capture();
  signal.throwIfAborted();
  if (!image.startsWith("data:image/")) {
    throw new Error(t("fcboard.no_content_recognized_select_the_area_again"));
  }
  const instruction =
    'Recognize the hand-drawn geometry and return only {"shape":"rectangle|ellipse|line|arrow|triangle|star|diamond|pentagon|hexagon"} for the closest match. Return {"none":true} when uncertain.';
  const result = parseJSON(
    await chat([visualMessage(instruction, image)], signal),
  ) as Record<string, unknown>;
  signal.throwIfAborted();
  if (
    mode === "shape" &&
    [
      "rectangle",
      "ellipse",
      "line",
      "arrow",
      "triangle",
      "star",
      "diamond",
      "pentagon",
      "hexagon",
    ].includes(String(result?.shape))
  ) {
    return {
      kind: "shape",
      shape: result.shape as Extract<
        InkRecognitionResult,
        { kind: "shape" }
      >["shape"],
    };
  }
  throw new Error("No recognized ink object");
}
