import { t } from "@fcboard/fcboard/i18n";

import { saveWorkerCurve } from "./plotModel";

import {
  calculationNotation,
  hasLatexMath,
  unwrapMathColumn,
} from "./mathNotation";

type MathPreparation = "function" | "calculation";
let standby:
  | {
      worker: Worker;
      prepared: Set<MathPreparation>;
    }
  | undefined;
let releaseGeneration = 0;
let activeWorkers = 0;
const createMathWorker = () =>
  new Worker(new URL("./math.worker.ts", import.meta.url), { type: "module" });

export const releaseMathWorker = () => {
  releaseGeneration++;
  if (standby) {
    const current = standby;
    standby = undefined;
    current.worker.terminate();
  }
};

const parkMathWorker = (worker: Worker, prepared: Set<MathPreparation>) => {
  const retire = () => {
    if (standby?.worker === worker) {
      releaseMathWorker();
    }
  };
  worker.onmessage = null;
  worker.onerror = (event) => {
    event.preventDefault();
    retire();
  };
  worker.onmessageerror = retire;
  standby = {
    worker,
    prepared,
  };
  return standby;
};

export const prepareMathWorker = (mode: MathPreparation) => {
  if (
    typeof Worker === "undefined" ||
    activeWorkers > 0 ||
    standby?.prepared.has(mode)
  ) {
    return;
  }
  try {
    const idle = standby ?? parkMathWorker(createMathWorker(), new Set());
    idle.worker.postMessage({ prepare: mode });
    idle.prepared.add(mode);
  } catch {
    releaseMathWorker();
  }
};

/** A symbolic solver can loop on valid syntax. Cancellation/timeout terminates its worker. */
export const calculateAsync = async (
  input: string,
  signal?: AbortSignal,
): Promise<string> => {
  signal?.throwIfAborted();
  // Two short integers and one operator need no symbolic engine. The bounds
  // keep every intermediate exact in Number and the displayed result decimal.
  const integers =
    input.length <= 32 &&
    /^\s*(-?\d{1,4})\s*([+*×/÷∕-])\s*(-?\d{1,4})\s*[=＝]?\s*$/.exec(input);
  if (integers) {
    const left = Number(integers[1]);
    const right = Number(integers[3]);
    switch (integers[2]) {
      case "+":
        return String(left + right);
      case "-":
        return String(left - right);
      case "/":
      case "÷":
      case "∕":
        if (right && left % right === 0) {
          return String(left / right);
        }
        // Preserve exact fractions and the solver's division-by-zero checks.
        break;
      default:
        return String(left * right);
    }
  }
  if (
    typeof Worker === "undefined" &&
    /^[\d\s.eE+\-*/%()]+$/.test(calculationNotation(input))
  ) {
    const { calculateLocal } = await import("./mathCalculation");
    signal?.throwIfAborted();
    return calculateLocal(input);
  }
  const notation = input.trim().replace(/^\$\$?|\$\$?$/g, "");
  const latex =
    hasLatexMath(notation) && unwrapMathColumn(notation) === notation
      ? notation.replace(/[÷∕／]/g, "\\div ").replace(/\s*[=＝]\s*$/, "")
      : undefined;
  return requestMathWorker(
    latex === undefined ? { expression: notation } : { latex },
    "answer",
    signal,
  );
};

export type MathWorkerInput =
  | { expression: string }
  | { latex: string }
  | { functionLatex: string };
type MathWorkerResult = { answer: string; plot: import("./math").Plot };

export const requestMathWorker = <K extends keyof MathWorkerResult>(
  input: MathWorkerInput,
  result: K,
  signal?: AbortSignal,
): Promise<MathWorkerResult[K]> => {
  signal?.throwIfAborted();
  if (typeof Worker === "undefined") {
    throw new Error(t("fcboard.this_expression_has_no_available_result"));
  }
  return new Promise<MathWorkerResult[K]>((resolve, reject) => {
    const generation = releaseGeneration;
    const idle = standby;
    const worker = idle?.worker ?? createMathWorker();
    const prepared = idle?.prepared ?? new Set<MathPreparation>();
    if (idle) {
      standby = undefined;
    }
    activeWorkers++;
    let finished = false;
    const finish = (
      answer?: MathWorkerResult[K],
      failure?: unknown,
      reusable = false,
    ) => {
      if (finished) {
        return;
      }
      finished = true;
      activeWorkers--;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (reusable && !standby && generation === releaseGeneration) {
        parkMathWorker(worker, prepared);
      } else {
        worker.terminate();
      }
      if (failure) {
        reject(failure);
      } else if (answer) {
        resolve(answer);
      } else {
        reject(new Error(t("fcboard.this_expression_has_no_available_result")));
      }
    };
    const abort = () =>
      finish(
        undefined,
        signal?.reason || new DOMException("Aborted", "AbortError"),
      );
    // Cold WebViews can take longer to import the worker modules than to
    // compute the expression. Bound startup and solver execution separately.
    let timer = setTimeout(() => finish(), 20000);
    let solving = false;
    signal?.addEventListener("abort", abort, { once: true });
    worker.onmessage = (
      event: MessageEvent<
        Partial<MathWorkerResult> & {
          error?: unknown;
          started?: boolean;
          geometry?: Parameters<typeof saveWorkerCurve>[2];
        }
      >,
    ) => {
      if (signal?.aborted) {
        abort();
        return;
      }
      const payload = event.data;
      if (payload.started) {
        if (!solving) {
          solving = true;
          clearTimeout(timer);
          timer = setTimeout(() => finish(), 6000);
        }
        return;
      }
      const values: Partial<MathWorkerResult> = payload;
      const value = values[result];
      const valid =
        result === "answer"
          ? typeof value === "string" && !!value
          : typeof value === "object" && !!value;
      if (typeof event.data.error === "string") {
        finish(undefined, new Error(event.data.error), true);
      } else {
        if (
          valid &&
          result === "plot" &&
          signal &&
          payload.plot &&
          payload.geometry
        ) {
          saveWorkerCurve(signal, payload.plot, payload.geometry);
        }
        finish(valid ? value : undefined, undefined, valid);
      }
    };
    worker.onerror = (event) => {
      event.preventDefault();
      finish();
    };
    worker.onmessageerror = () => finish();
    try {
      worker.postMessage(input);
    } catch (failure) {
      finish(undefined, failure);
    }
  });
};
