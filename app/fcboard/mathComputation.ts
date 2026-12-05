import { t } from "@fcboard/fcboard/i18n";

import { calculationNotation, hasLatexMath } from "./mathNotation";
import { LOCAL_MODEL_IDLE_MS } from "./localInferenceQueue";

type MathPreparation = "function" | "calculation";
let standby:
  | {
      worker: Worker;
      prepared: Set<MathPreparation>;
      expiry: ReturnType<typeof setTimeout>;
    }
  | undefined;
const createMathWorker = () =>
  new Worker(new URL("./math.worker.ts", import.meta.url), { type: "module" });

export const releaseMathWorker = () => {
  if (standby) {
    const current = standby;
    standby = undefined;
    clearTimeout(current.expiry);
    current.worker.terminate();
  }
};

const parkMathWorker = (worker: Worker, prepared: Set<MathPreparation>) => {
  const expire = () => {
    if (standby?.worker === worker) {
      releaseMathWorker();
    }
  };
  worker.onmessage = null;
  worker.onerror = (event) => {
    event.preventDefault();
    expire();
  };
  worker.onmessageerror = expire;
  standby = {
    worker,
    prepared,
    expiry: setTimeout(expire, LOCAL_MODEL_IDLE_MS),
  };
  return standby;
};

export const prepareMathWorker = (mode: MathPreparation) => {
  if (typeof Worker === "undefined" || standby?.prepared.has(mode)) {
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
  const normalized = input
    .replace(/[÷∕／]|\\div(?![A-Za-z])/g, "/")
    .replace(/\\(?:times|cdot)(?![A-Za-z])/g, "*")
    .replace(/\\bmod(?![A-Za-z])/g, "%");
  const latex =
    hasLatexMath(normalized) &&
    !/^\s*\\begin\{(?:array|aligned)\}/.test(normalized)
      ? input
          .trim()
          .replace(/[÷∕／]/g, "\\div ")
          .replace(/^\$\$?|\$\$?$/g, "")
          .replace(/\s*[=＝]\s*$/, "")
      : undefined;
  const expression =
    latex === undefined ? calculationNotation(normalized) : undefined;
  if (expression && /^[\d\s.eE+\-*/%()]+$/.test(expression)) {
    const { prepareCalculation, evaluateNumericCalculation } = await import(
      "./calculationSyntax"
    );
    signal?.throwIfAborted();
    return evaluateNumericCalculation(prepareCalculation(normalized).node!);
  }
  return requestMathWorker(
    latex === undefined ? { expression: normalized } : { latex },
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
    const idle = standby;
    const worker = idle?.worker ?? createMathWorker();
    const prepared = idle?.prepared ?? new Set<MathPreparation>();
    if (idle) {
      clearTimeout(idle.expiry);
      standby = undefined;
    }
    let finished = false;
    const finish = (answer?: MathWorkerResult[K], failure?: unknown) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (!failure && answer && !standby) {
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
    const timer = setTimeout(() => finish(), 6000);
    signal?.addEventListener("abort", abort, { once: true });
    worker.onmessage = (
      event: MessageEvent<Partial<MathWorkerResult> & { error?: unknown }>,
    ) => {
      if (signal?.aborted) {
        abort();
        return;
      }
      const payload: Partial<MathWorkerResult> = event.data;
      const value = payload[result];
      const valid =
        result === "answer"
          ? typeof value === "string" && !!value
          : typeof value === "object" && !!value;
      finish(valid && !event.data.error ? value : undefined);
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
