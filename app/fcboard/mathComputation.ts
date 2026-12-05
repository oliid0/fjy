import { t } from "@fcboard/fcboard/i18n";

import { calculationNotation } from "./mathNotation";

/** A symbolic solver can loop on valid syntax. Cancellation/timeout terminates its worker. */
export const calculateAsync = async (
  input: string,
  signal?: AbortSignal,
): Promise<string> => {
  signal?.throwIfAborted();
  const normalized = input
    .replace(/[÷∕／]|\\div(?![A-Za-z])/g, "/")
    .replace(/\\(?:times|cdot)(?![A-Za-z])/g, "*")
    .replace(/\\%/g, "%")
    .replace(/\\bmod(?![A-Za-z])/g, "%");
  const latex =
    /\\[A-Za-z]+/.test(normalized) &&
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
    const worker = new Worker(new URL("./math.worker.ts", import.meta.url), {
      type: "module",
    });
    let finished = false;
    const finish = (answer?: MathWorkerResult[K], failure?: unknown) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      worker.terminate();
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
