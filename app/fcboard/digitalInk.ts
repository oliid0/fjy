import { Capacitor, registerPlugin } from "@capacitor/core";
import { getLanguage } from "@fcboard/fcboard/i18n";
import { getElementAbsoluteCoords } from "@fcboard/element";

import type { FcboardElement } from "@fcboard/element/types";

import { packForLocale, openLanguagePacks } from "./languagePacks";

import type { PluginListenerHandle } from "@capacitor/core";
import type { HandwritingPacks } from "./languagePacks";

export type InkPoint = [number, number];
export type InkInput = InkPoint[][];
export type InkPurpose = "selection-search";
export type InkRegion = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};
export const digitalInkEngine = registerPlugin<{
  recognize(options: {
    payload: string;
    language: string;
    id?: string;
    selectionSearch?: boolean;
  }): Promise<{ candidates: string[]; engine: string }>;
  cancel(options: { id: string }): Promise<void>;
  prepare(options: { language: string }): Promise<{ prepared: boolean }>;
  status(): Promise<{ fast: boolean; busy: boolean }>;
  listPacks(): Promise<HandwritingPacks>;
  downloadPack(options: { tag: string }): Promise<HandwritingPacks>;
  deletePack(options: { tag: string }): Promise<HandwritingPacks>;
  addListener(
    event: "packsChanged",
    listener: (state: HandwritingPacks) => void,
  ): Promise<PluginListenerHandle>;
}>("FcboardDigitalInk");

const preparedLanguages = new Map<string, number>();
const preparingLanguages = new Set<string>();
const defaultBudget = { fast: false, busy: false };
let budget = defaultBudget;
let checkedAt = -Infinity;
let budgetRequest: Promise<typeof defaultBudget> | undefined;

export const handwritingBudget = () => {
  if (!hasDigitalInk() || performance.now() - checkedAt < 750) {
    return Promise.resolve(budget);
  }
  if (!budgetRequest) {
    budgetRequest = Promise.resolve()
      .then(() => digitalInkEngine.status())
      .then((current) => (budget = current ?? defaultBudget))
      .catch(() => (budget = defaultBudget))
      .finally(() => {
        checkedAt = performance.now();
        budgetRequest = undefined;
      });
  }
  return budgetRequest;
};

export const fastHandwriting = () => budget.fast && !budget.busy;

export const prepareDigitalInk = (language: string) => {
  if (
    !hasDigitalInk() ||
    preparingLanguages.has(language) ||
    (preparedLanguages.get(language) ?? -Infinity) > Date.now() - 7500
  ) {
    return;
  }
  preparingLanguages.add(language);
  void handwritingBudget()
    .then(async ({ busy }) => {
      if (!busy && (await digitalInkEngine.prepare({ language })).prepared) {
        preparedLanguages.set(language, Date.now());
      }
    })
    .catch(() => {})
    .finally(() => preparingLanguages.delete(language));
};

export const recognizeNativeInk = (
  options: {
    strokes: InkInput;
    language: string;
    writingArea?: { width: number; height: number };
    purpose?: InkPurpose;
  },
  signal: AbortSignal,
) => {
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  return new Promise<{ candidates: string[]; engine: string }>(
    (resolve, reject) => {
      const abort = () => {
        void digitalInkEngine.cancel({ id }).catch(() => {});
        reject(
          signal.reason ||
            new DOMException("Handwriting changed", "AbortError"),
        );
      };
      signal.addEventListener("abort", abort, { once: true });
      void digitalInkEngine
        .recognize({
          language: options.language,
          id,
          ...(options.purpose === "selection-search" && {
            selectionSearch: true,
          }),
          payload: JSON.stringify({
            strokes: options.strokes,
            writingArea: options.writingArea,
          }),
        })
        .then((result) => {
          signal.throwIfAborted();
          preparedLanguages.set(options.language, Date.now());
          resolve(result);
        })
        .catch(reject)
        .finally(() => signal.removeEventListener("abort", abort));
    },
  );
};

// Clip each sampled segment to the selected rectangle, without connecting gaps
// or admitting handwriting outside the selection. Coordinates remain in scene units.
export const clipInk = (input: InkInput, region?: InkRegion): InkInput => {
  if (!region) {
    return input;
  }
  const output: InkInput = [];
  for (const points of input) {
    let part: InkPoint[] = [];
    const end = () => {
      if (part.length) {
        output.push(part);
        part = [];
      }
    };
    if (points.length === 1) {
      const [x, y] = points[0];
      if (
        x >= region.left &&
        x <= region.right &&
        y >= region.top &&
        y <= region.bottom
      ) {
        output.push(points);
      }
    }
    for (let index = 1; index < points.length; index++) {
      const a = points[index - 1];
      const b = points[index];
      let start = 0;
      let finish = 1;
      for (const [origin, delta, low, high] of [
        [a[0], b[0] - a[0], region.left, region.right],
        [a[1], b[1] - a[1], region.top, region.bottom],
      ]) {
        if (!delta) {
          if (origin < low || origin > high) {
            finish = -1;
          }
        } else {
          const t1 = (low - origin) / delta;
          const t2 = (high - origin) / delta;
          start = Math.max(start, Math.min(t1, t2));
          finish = Math.min(finish, Math.max(t1, t2));
        }
      }
      if (start > finish) {
        end();
        continue;
      }
      const point = (t: number): InkPoint => [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
      ];
      const first = point(start);
      const last = part.at(-1);
      if (!last || Math.hypot(last[0] - first[0], last[1] - first[1]) > 1e-6) {
        end();
        part.push(first);
      }
      part.push(point(finish));
      if (finish < 1) {
        end();
      }
    }
    end();
  }
  return output;
};

/** Raw samples, with object movement/rotation applied, in the original stroke order. */
export const boardInk = (
  elements: readonly FcboardElement[],
  region?: InkRegion,
): InkInput =>
  clipInk(
    elements.flatMap((element) => {
      if (element.isDeleted || element.type !== "freedraw") {
        return [];
      }
      const [, , , , cx, cy] = getElementAbsoluteCoords(element, new Map());
      const cos = Math.cos(element.angle);
      const sin = Math.sin(element.angle);
      const points = element.points.map(([x, y]): InkPoint => {
        const dx = element.x + x - cx;
        const dy = element.y + y - cy;
        return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
      });
      return points.length ? [points] : [];
    }),
    region,
  );

export const hasDigitalInk = () => Capacitor.isNativePlatform();
/** The original EMOJI_PEN uses this classifier rather than text OCR. */
export const recognizeEmojiInk = async (
  strokes: InkInput,
  signal: AbortSignal,
) => {
  signal.throwIfAborted();
  if (!hasDigitalInk() || !strokes.length) {
    return [];
  }
  const result = await recognizeNativeInk(
    {
      strokes,
      language: "zxx-Zsye-x-emoji",
    },
    signal,
  );
  signal.throwIfAborted();
  return result.candidates;
};
export const recognizeDigitalInk = async (
  strokes: InkInput,
  signal: AbortSignal,
  kind: "text" | "math",
  languageHint?: string,
  writingArea?: { width: number; height: number },
  purpose?: InkPurpose,
) => {
  signal.throwIfAborted();
  const language = languageHint || currentTextInkLanguage();
  let result;
  try {
    result = await recognizeNativeInk(
      {
        strokes,
        language: kind === "math" ? "en-US" : language,
        ...(writingArea && { writingArea }),
        purpose,
      },
      signal,
    );
  } catch (error) {
    signal.throwIfAborted();
    if (
      !signal.aborted &&
      (error as { code?: string }).code === "HANDWRITING_MODEL_REQUIRED"
    ) {
      openLanguagePacks(kind === "math" ? "en-US" : language, true);
    }
    throw error;
  }
  signal.throwIfAborted();
  return result.candidates.filter(
    (text) => typeof text === "string" && text.trim(),
  );
};
export const currentTextInkLanguage = () => packForLocale(getLanguage().code);
