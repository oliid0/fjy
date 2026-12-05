import { getLanguage, t } from "@fcboard/fcboard/i18n";

import { recognizeHandwriting } from "./ocr";
import { recognizeMath } from "./mathRecognition";
import { repairMathInk } from "./mathNotation";
import { currentSettings } from "./settings";
import { prepareMathWorker } from "./mathComputation";
import { LOCAL_MODEL_IDLE_MS } from "./localInferenceQueue";
import { explainLanguage, translateLanguageImage } from "./languageStudy";
import {
  prepareLocalTranslation,
  releaseLocalTranslation,
  translationInkPair,
} from "./localTranslation";
import { columnCalculation } from "./columnCalculation";
import { calculationInk } from "./calculationInk";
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

let boardMode: InkAssistMode | undefined;
let documentMode: { mode?: InkAssistMode } | undefined;
let lastOcrPreparation = -Infinity;
let translationKey: string | undefined;
let recentTranslationSource: string | undefined;
let translationPreparation:
  | { controller: AbortController; time: number; key: string }
  | undefined;

let pendingLanguageInk = 0;
let translationUsed = false;

const releaseTranslationIfIdle = () => {
  if (translationKey || pendingLanguageInk || !translationUsed) {
    return;
  }
  translationUsed = false;
  recentTranslationSource = undefined;
  translationPreparation?.controller.abort();
  translationPreparation = undefined;
  void releaseLocalTranslation()?.catch(() => {});
};

export const retainLanguageInk = () => {
  pendingLanguageInk++;
  return () => {
    pendingLanguageInk--;
    releaseTranslationIfIdle();
  };
};

/** The foreground document, when present, owns the selected pen. */
export const prepareInkAssist = (
  mode: InkAssistMode | undefined,
  surface: "board" | "document",
  active = true,
) => {
  if (surface === "board") {
    boardMode = mode;
  } else {
    documentMode = active ? { mode } : undefined;
  }
  const selected = documentMode ? documentMode.mode : boardMode;
  const settings = currentSettings();
  const language =
    settings.inkLanguage === "auto"
      ? currentTextInkLanguage()
      : settings.inkLanguage;
  const math = selected === "calculation" || selected === "function";
  const localLanguage =
    selected === "language" && settings.translationProvider === "local";
  const nextKey = localLanguage ? language : undefined;
  if (nextKey !== translationKey) {
    if (nextKey && nextKey !== translationPreparation?.key) {
      recentTranslationSource = undefined;
    }
    translationKey = nextKey;
    releaseTranslationIfIdle();
  }
  if (math) {
    prepareMathWorker(selected);
  }
  const inkLanguage =
    selected === "shape"
      ? "zxx-Zsym-x-shapes"
      : selected === "magic"
      ? "zxx-Zsye-x-emoji"
      : math && settings.mathRecognition === "local"
      ? "en-US"
      : localLanguage
      ? language
      : selected === "text"
      ? currentTextInkLanguage()
      : undefined;
  if (inkLanguage) {
    if (hasDigitalInk()) {
      prepareDigitalInk(inkLanguage);
    } else if (
      import.meta.env.VITE_NATIVE_INFERENCE !== "true" &&
      (selected === "text" || localLanguage || math) &&
      Date.now() - lastOcrPreparation >= LOCAL_MODEL_IDLE_MS / 2
    ) {
      lastOcrPreparation = Date.now();
      void import("./localOcr")
        .then(({ prepareLocalHandwriting }) => prepareLocalHandwriting())
        .catch(() => {});
    }
  }
  // The recognized script can still switch direction. Warm only one pair so
  // selecting the pen never loads both OPUS models on a low-memory device.
  const source = recentTranslationSource ?? language.split("-")[0];
  if (
    nextKey &&
    (!translationPreparation ||
      Date.now() - translationPreparation.time >= LOCAL_MODEL_IDLE_MS / 2)
  ) {
    const controller = new AbortController();
    translationUsed = true;
    translationPreparation = { controller, time: Date.now(), key: nextKey };
    void prepareLocalTranslation(
      source,
      controller.signal,
      getLanguage().code,
    ).catch(() => {});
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
    const results = new Map<string, MathResult>();
    const sourceLanguage =
      languageHint ||
      (mode === "language" && settings.inkLanguage !== "auto"
        ? settings.inkLanguage
        : undefined);
    const acceptMath = mathMode
      ? async (candidate: string) => {
          try {
            const normalized = normalizedMath(candidate);
            if (
              mathMode === "calculation" &&
              /^\d+(?:\.\d+)?$/.test(normalized)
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
        return repairMathInk(candidate, mathMode);
      }
      if (mathMode === "function") {
        const aligned = candidate.match(
          /^\\begin\{aligned\}([\s\S]+)\\end\{aligned\}$/,
        );
        if (aligned) {
          return aligned[1]
            .split(/\\\\/)
            .map((line) => repairMathInk(line.replace(/&/g, ""), mathMode))
            .join("\n");
        }
      }
      return mathMode ? repairMathInk(candidate, mathMode) : candidate;
    };
    const transcription = await recognizeHandwriting(
      capture,
      signal,
      () => {},
      mathMode ? "math" : "text",
      acceptMath,
      strokes,
      mathMode ? "en-US" : sourceLanguage,
      mode === "language",
      writingArea,
      mathMode,
    );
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
      const pair = translationInkPair(text, targetLanguage, sourceLanguage);
      translationUsed = true;
      const study = await explainLanguage(
        text,
        signal,
        pair.target,
        undefined,
        false,
        pair.source,
      );
      assertLanguageCurrent();
      if (translationKey && pair.source) {
        recentTranslationSource = pair.source.split("-")[0].toLowerCase();
        if (translationPreparation) {
          translationPreparation.time = Date.now();
        }
      }
      return {
        kind: "language",
        text,
        study,
        translation: study.translation,
        targetLanguage: pair.target,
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
