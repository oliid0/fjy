import { getLanguage, t } from "@fcboard/fcboard/i18n";

import { recognizeHandwriting, recognizeMathImage } from "./ocr";
import { recognizeMath } from "./mathRecognition";
import { currentSettings } from "./settings";
import { explainLanguage, translateLanguageImage } from "./languageStudy";
import { columnCalculation } from "./columnCalculation";
import {
  calculationInk,
  numericSumCandidate,
  preservesMathInkStructure,
} from "./calculationInk";
import { fitInkShape, isShapeClosed } from "./shapeRecognition";
import {
  currentTextInkLanguage,
  hasDigitalInk,
  prepareDigitalInk,
  recognizeNativeInk,
} from "./digitalInk";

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

export const prepareInkAssist = (mode?: InkAssistMode) => {
  const settings = currentSettings();
  if (
    (mode === "calculation" || mode === "function") &&
    settings.mathRecognition === "local"
  ) {
    prepareDigitalInk("en-US");
  } else if (mode === "language" && settings.translationProvider === "local") {
    prepareDigitalInk(
      settings.inkLanguage === "auto"
        ? currentTextInkLanguage()
        : settings.inkLanguage,
    );
  }
};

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
      settings.mathRecognition === "cloud") ||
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
    const mathMode =
      mode === "function" || mode === "calculation" ? mode : undefined;
    const cloudMath =
      mathMode !== undefined && settings.mathRecognition === "cloud";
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
      writingArea ||
      mode === "language" ||
      mode === "function" ||
      mode === "calculation"
        ? writingArea
          ? [
              mode === "function" || mode === "calculation"
                ? "en-US"
                : sourceLanguage,
              mode !== "text",
              writingArea,
            ]
          : [
              mode === "function" || mode === "calculation"
                ? "en-US"
                : sourceLanguage,
              mode !== "text",
            ]
        : languageHint
        ? [languageHint]
        : [];
    const acceptMath = mathMode
      ? async (candidate: string) => {
          try {
            const normalized = normalizedMath(candidate);
            if (
              (cloudMath && !preservesMathInkStructure(strokes, normalized)) ||
              (mathMode === "calculation" && /^\d+(?:\.\d+)?$/.test(normalized))
            ) {
              return false;
            }
            results.set(
              normalized,
              await recognizeMath(normalized, mathMode, signal),
            );
            return true;
          } catch {
            signal.throwIfAborted();
            return false;
          }
        }
      : undefined;
    const normalizedMath = (candidate: string) => {
      if (mathMode === "calculation") {
        return numericSumCandidate(strokes, candidate);
      }
      if (mathMode === "function") {
        const aligned = candidate.match(
          /^\\begin\{aligned\}([\s\S]+)\\end\{aligned\}$/,
        );
        if (aligned) {
          return aligned[1]
            .split(/\\\\/)
            .map((line) => line.replace(/&/g, "").trim())
            .join("\n");
        }
      }
      return candidate;
    };
    let transcription: string;
    if (cloudMath) {
      transcription = await recognizeMathImage(
        await capture(),
        signal,
        mathMode,
      );
      if (!(await acceptMath!(transcription))) {
        throw new Error(
          t("fcboard.no_content_recognized_select_the_area_again"),
        );
      }
    } else {
      transcription = await recognizeHandwriting(
        capture,
        signal,
        () => {},
        mathMode ? "math" : "text",
        acceptMath,
        strokes,
        ...recognitionOptions,
      );
    }
    signal.throwIfAborted();
    const text = normalizedMath(transcription);
    if (!text.trim() || text.length > 4000) {
      throw new Error("Invalid handwriting result");
    }
    if (mode === "text") {
      return { kind: "text", text };
    }
    if (mode === "language") {
      assertLanguageCurrent();
      const study = await explainLanguage(
        text,
        signal,
        targetLanguage,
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
        targetLanguage,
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
  throw new Error("No local shape match; keep the original ink");
}
