import "../../packages/fcboard/vendor/vega/compatibility.js";

import type { OfflineTask } from "./offlineInference";

let translator:
  | import("@huggingface/transformers").TranslationPipeline
  | undefined;

/** CPU/WASM only: no WebGPU, remote model endpoints, native ABI or thread pools. */
self.onmessage = async (
  event: MessageEvent<{ id: number; task: OfflineTask; base: string }>,
) => {
  const { id, task, base } = event.data;
  try {
    const origin = new URL(base);
    if (origin.origin !== self.location.origin) {
      throw new Error("Local model origin mismatch");
    }
    const { env, pipeline } = await import("@huggingface/transformers");
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = base;
    env.useBrowserCache = false;
    env.backends.onnx.wasm!.numThreads = 1;
    env.backends.onnx.wasm!.proxy = false;
    env.backends.onnx.wasm!.wasmPaths = `${base}runtime/translation/`;
    translator ||= await pipeline<"translation">(
      "translation",
      `Xenova/opus-mt-${task.source}-${task.target}`,
      { device: "wasm", dtype: "q8", local_files_only: true },
    );
    if (task.prepare) {
      self.postMessage({ id, ok: true });
      return;
    }
    // Upstream's callback type requires a full GenerationConfig, while
    // _call() merges these documented partial overrides into model defaults.
    const generation = {
      max_new_tokens: 256,
      num_beams: 1,
      do_sample: false,
      repetition_penalty: 1.15,
      no_repeat_ngram_size: 3,
    } as NonNullable<Parameters<NonNullable<typeof translator>>[1]>;
    // The upstream multilingual Chinese model requires this target token.
    const input =
      task.source === "en" && task.target === "zh"
        ? `>>cmn_Hans<< ${task.text}`
        : task.text;
    let result = await translator(input, generation);
    const invalid = () => {
      const line = result[0];
      return (
        !!line &&
        "translation_text" in line &&
        /[\p{Private_Use}\uFFFD]/u.test(line.translation_text)
      );
    };
    if (
      task.source === "en" &&
      task.target === "zh" &&
      invalid() &&
      /^[a-z][a-z'-]*$/.test(task.text)
    ) {
      const word = task.text[0].toUpperCase() + task.text.slice(1);
      result = await translator(`>>cmn_Hans<< ${word}`, generation);
    }
    if (invalid()) {
      throw new Error("Local translation returned unusable characters");
    }
    self.postMessage({ id, ok: true, result });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
