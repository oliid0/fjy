import { registerPlugin } from "@capacitor/core";

const engine = registerPlugin<{
  infer(options: {
    id: string;
    kind: "translation";
    text?: string;
    prepare?: boolean;
    source: "en" | "zh";
    target: "en" | "zh";
  }): Promise<{
    language?: string;
    translation?: string;
  }>;
  releaseTranslation(): Promise<void>;
  cancel(options: { id: string }): Promise<void>;
}>("FcboardLocalInference");

/** Only text crosses the bridge. Model weights and tensors stay native. */
export const releaseNativeTranslation = () => engine.releaseTranslation();

export const inferNatively = (
  task: Omit<Parameters<typeof engine.infer>[0], "id">,
  signal: AbortSignal,
) => {
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  return new Promise<Awaited<ReturnType<typeof engine.infer>>>(
    (resolve, reject) => {
      const abort = () => {
        void engine.cancel({ id }).catch(() => {});
        reject(
          signal.reason ||
            new DOMException("Inference cancelled", "AbortError"),
        );
      };
      signal.addEventListener("abort", abort, { once: true });
      void engine
        .infer({ ...task, id })
        .then((result) => {
          signal.throwIfAborted();
          resolve(result);
        })
        .catch(reject)
        .finally(() => signal.removeEventListener("abort", abort));
    },
  );
};
