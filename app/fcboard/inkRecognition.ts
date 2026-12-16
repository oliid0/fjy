import { getLanguage, t } from "@fcboard/fcboard/i18n";

import { recognizeHandwriting } from "./ocr";
import { recognizeMath } from "./mathRecognition";
import { repairMathInk } from "./mathNotation";
import { currentSettings } from "./settings";
import { prepareMathWorker } from "./mathComputation";
import { boardServicesMayPrepare } from "./boardStartup";
import { LOCAL_MODEL_IDLE_MS } from "./localInferenceQueue";
import { explainLanguage, translateLanguageImage } from "./languageStudy";
import {
  prepareLocalTranslation,
  releaseLocalTranslation,
  languagePenSource,
} from "./localTranslation";
import { columnCalculation } from "./columnCalculation";
import { calculationInk, functionInkSides } from "./calculationInk";
import { fitInkShape, isShapeClosed } from "./shapeRecognition";
import {
  currentTextInkLanguage,
  fastHandwriting,
  handwritingBudget,
  hasDigitalInk,
  prepareDigitalInk,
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

// Run once after the first writable frame. No service or import is awaited
// by startup, pen selection or input. Native strokes bypass DOM idle checks.
export const scheduleMathPreparation = () => {
  if (!hasDigitalInk() || !boardServicesMayPrepare()) {
    return;
  }
  let stopped = false;
  let timer: number | undefined;
  let idle: number | undefined;
  let stage = 0;
  let retries = 0;
  let waitedForStartup = false;
  const queue = (delay: number) => {
    if (stopped || document.hidden) {
      return;
    }
    timer = window.setTimeout(() => {
      timer = undefined;
      if (typeof requestIdleCallback === "function") {
        idle = requestIdleCallback(run);
      } else {
        void run();
      }
    }, delay);
  };
  let running = false;
  const run = async () => {
    idle = undefined;
    if (stopped || document.hidden) {
      return;
    }
    running = true;
    const { busy, recentTouch, fast } = await handwritingBudget(true);
    if (!stopped && !document.hidden) {
      // On a slow board the first idle callback can precede the first
      // real touch. Keep speculative model loading off that first gesture.
      if (!fast && !waitedForStartup) {
        waitedForStartup = true;
        running = false;
        queue(7500);
        return;
      }
      if (busy || recentTouch) {
        running = false;
        if (++retries < 20) {
          queue(1000);
        } else {
          stop();
        }
        return;
      }
      retries = 0;
      if (stage === 0) {
        if (currentSettings().mathRecognition === "local") {
          const preparation = prepareDigitalInk("en-US");
          if (!fast) {
            await preparation;
          }
        }
      } else if (stage === 1) {
        await import("./FunctionGraphInteraction").catch(() => {});
      } else {
        prepareMathWorker("function");
        prepareMathWorker("calculation");
        stop();
        return;
      }
      stage++;
    }
    running = false;
    queue(fast ? 0 : 160);
  };
  const resume = () => {
    if (!running && timer === undefined && idle === undefined) {
      queue(450);
    }
  };
  const stop = () => {
    stopped = true;
    window.clearTimeout(timer);
    if (idle !== undefined) {
      cancelIdleCallback(idle);
    }
    document.removeEventListener("visibilitychange", resume);
  };
  document.addEventListener("visibilitychange", resume);
  resume();
  return stop;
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
  const targetLanguage = getLanguage().code;
  const sourcePack = languagePenSource(targetLanguage, settings.inkLanguage);
  const nextKey =
    localLanguage && sourcePack ? `${sourcePack}:${targetLanguage}` : undefined;
  if (nextKey !== translationKey) {
    translationKey = nextKey;
    releaseTranslationIfIdle();
  }
  if (!selected || !boardServicesMayPrepare()) {
    return;
  }
  const prepare = (limited = false) => {
    if (selected === "function" && surface === "board") {
      void import("./FunctionGraphInteraction").catch(() => {});
    }
    const inkLanguage =
      selected === "magic"
        ? "zxx-Zsye-x-emoji"
        : math && settings.mathRecognition === "local"
        ? "en-US"
        : localLanguage
        ? sourcePack || language
        : selected === "text"
        ? currentTextInkLanguage()
        : undefined;
    let nativePreparation;
    if (inkLanguage) {
      if (hasDigitalInk()) {
        nativePreparation = prepareDigitalInk(inkLanguage);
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
    if (math) {
      // If startup preparation was deferred, give the native model priority
      // on constrained boards. A real expression never waits for this task.
      if (limited && nativePreparation) {
        void nativePreparation.then(() => {
          if (
            !document.hidden &&
            (documentMode ? documentMode.mode : boardMode) === selected
          ) {
            prepareMathWorker(selected);
          }
        });
      } else {
        prepareMathWorker(selected);
      }
    }
    if (
      nextKey &&
      sourcePack &&
      (nextKey !== translationPreparation?.key ||
        Date.now() - translationPreparation.time >= LOCAL_MODEL_IDLE_MS / 2)
    ) {
      translationPreparation?.controller.abort();
      const controller = new AbortController();
      translationUsed = true;
      translationPreparation = { controller, time: Date.now(), key: nextKey };
      void prepareLocalTranslation(
        sourcePack.split("-")[0],
        controller.signal,
        targetLanguage,
      ).catch(() => {});
    }
  };
  if (!hasDigitalInk()) {
    prepare();
    return;
  }
  void handwritingBudget().then(({ busy, limited }) => {
    const foreground = documentMode ? documentMode.mode : boardMode;
    if (
      !busy &&
      foreground === selected &&
      nextKey === translationKey &&
      getLanguage().code === targetLanguage
    ) {
      prepare(limited);
    }
  });
};

/** The source owns its equals sign; never synthesize another one. */
export const calculationAnswerText = (
  result: Extract<InkRecognitionResult, { kind: "calculation" }>,
) => result.answer.replace(/^[=＝]+\s*/, "");

const inkPause = {
  text: 1300,
  shape: 1000,
  magic: 1600,
  calculation: 560,
  function: 900,
  language: 3000,
};
const fastInkPause: typeof inkPause = {
  text: inkPause.text,
  shape: 700,
  magic: 1000,
  calculation: 390,
  function: inkPause.function,
  language: 1700,
};

export const inkRecognitionDelay = (mode: InkAssistMode, ink?: InkInput) => {
  void handwritingBudget();
  if (mode === "calculation" && ink && calculationInk(ink).complete) {
    return 80;
  }
  // A handwritten x is often followed by a separately raised exponent.
  if (mode === "function" && ink && functionInkSides(ink)) {
    return 800;
  }
  return (fastHandwriting() ? fastInkPause : inkPause)[mode];
};

// User Timing events show up in WebView traces. Keep one sample per phase
// and never include stroke coordinates, text or model output.
export const recordMathPhase = (
  phase: "pause" | "recognizeAndSolve" | "solve" | "insert",
  start: number,
) => {
  if (typeof performance.measure !== "function") {
    return;
  }
  const name = `fcboard.math.${phase}`;
  try {
    performance.clearMeasures(name);
    performance.measure(name, { start });
  } catch {
    // Older WebViews only accept named marks.
  }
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
    const sourceLanguage =
      mode === "language"
        ? languagePenSource(targetLanguage, settings.inkLanguage)
        : languageHint;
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
        sourceLanguage,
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
    const started = mathMode ? performance.now() : 0;
    const evaluate = async (
      candidate: string,
      kind: "function" | "calculation",
    ) => {
      const start = performance.now();
      try {
        return await recognizeMath(candidate, kind, signal);
      } finally {
        recordMathPhase("solve", start);
      }
    };
    const results = new Map<string, MathResult>();
    const attempted = new Set<string>();
    const acceptMath = mathMode
      ? async (candidate: string) => {
          try {
            const normalized = normalizedMath(candidate);
            if (attempted.has(normalized)) {
              return results.has(normalized);
            }
            attempted.add(normalized);
            if (
              mathMode === "calculation" &&
              /^(?:\d+(?:\.\d+)?|\p{L})(?:\s*=)?$/u.test(normalized)
            ) {
              return false;
            }
            results.set(normalized, await evaluate(normalized, mathMode));
            return true;
          } catch {
            signal.throwIfAborted();
            return false;
          }
        }
      : mode === "language" && sourceLanguage?.startsWith("zh-")
      ? (candidate: string) => /\p{Script=Han}/u.test(candidate)
      : mode === "language" && sourceLanguage?.startsWith("en-")
      ? (candidate: string) =>
          /\p{Script=Latin}/u.test(candidate) &&
          !/\p{Script=Han}/u.test(candidate)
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
      translationUsed = true;
      const study = await explainLanguage(
        text,
        signal,
        targetLanguage,
        undefined,
        false,
        sourceLanguage,
      );
      assertLanguageCurrent();
      if (translationPreparation) {
        translationPreparation.time = Date.now();
      }
      return {
        kind: "language",
        text,
        study,
        translation: study.translation,
        targetLanguage,
      };
    }
    const result = results.get(text) || (await evaluate(text, mode));
    recordMathPhase("recognizeAndSolve", started);
    return {
      ...result,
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
  }
  throw new Error("No local shape match; keep the original ink");
}
