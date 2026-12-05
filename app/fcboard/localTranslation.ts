import { t } from "@fcboard/fcboard/i18n";

import { hasNativeTranslation, translateNatively } from "./nativeTranslation";
import { inferNatively, releaseNativeTranslation } from "./nativeInference";
import { trimLocalInference } from "./localInferenceQueue";

export const prepareLocalTranslation = async (
  source: string,
  signal: AbortSignal,
  targetLanguage: string,
) => {
  if (source !== "en" && source !== "zh") {
    if (hasNativeTranslation() && source !== targetLanguage.split("-")[0]) {
      // A short numeric input exercises the configured SDK translator.
      await translateNatively("1", targetLanguage, signal, source);
    }
    return;
  }
  const target = source === "zh" ? "en" : "zh";
  if (hasNativeTranslation()) {
    await inferNatively(
      { kind: "translation", source, target, prepare: true },
      signal,
    );
  } else if (import.meta.env.VITE_NATIVE_INFERENCE !== "true") {
    const { offlineInference } = await import("./offlineInference");
    await offlineInference(
      { kind: "translation", source, target, text: "", prepare: true },
      signal,
    );
  }
};

export const releaseLocalTranslation = () => {
  if (hasNativeTranslation()) {
    return releaseNativeTranslation();
  }
  trimLocalInference("translation:");
};

/** The bilingual pen translates the script it recognized into the other language. */
export const translationInkPair = (
  text: string,
  interfaceLanguage: string,
  sourceHint?: string,
) => {
  const hint = sourceHint?.split("-")[0].toLowerCase();
  const bilingual = !hint || hint === "en" || hint === "zh";
  if (bilingual && /\p{Script=Han}/u.test(text)) {
    return { source: "zh", target: "en" };
  }
  if (
    bilingual &&
    /[a-z]/i.test(text) &&
    /^[\p{ASCII}\p{Punctuation}\s]+$/u.test(text)
  ) {
    return { source: "en", target: "zh" };
  }
  return { source: sourceHint, target: interfaceLanguage };
};

/** Android uses the isolated native engine; only browsers load WASM. */
export const translateLocally = async (
  text: string,
  targetLanguage: string,
  signal: AbortSignal,
  sourceHint?: string,
) => {
  signal.throwIfAborted();
  if (!text.trim() || text.length > 4000) {
    throw new Error(t("fcboard.text_is_empty_or_too_long"));
  }
  const target = targetLanguage.toLowerCase().split("-")[0];
  const source =
    sourceHint?.toLowerCase().split("-")[0] ||
    (/[\u3400-\u9fff]/.test(text)
      ? "zh"
      : /^\p{ASCII}+$/u.test(text)
      ? "en"
      : undefined);
  if (
    (source !== "en" && source !== "zh") ||
    (target !== "zh" && target !== "en")
  ) {
    if (hasNativeTranslation()) {
      return translateNatively(text, targetLanguage, signal, sourceHint);
    }
    throw new Error(t("fcboard.local_translation_pair_unavailable"));
  }
  if (source === target) {
    return { language: source, translation: text };
  }
  // A compile-time branch around imports keeps browser workers out of APKs.
  if (import.meta.env.VITE_NATIVE_INFERENCE !== "true") {
    if (!hasNativeTranslation()) {
      if (
        source === "en" &&
        target === "zh" &&
        /^[a-z][a-z'-]{0,39}$/i.test(text.trim())
      ) {
        const controller = new AbortController();
        const abort = () => controller.abort(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        const requestSignal = controller.signal;
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            translateInBrowser(text, source, target, requestSignal),
            new Promise<{ language: string; translation: string }>(
              (resolve) => {
                timer = setTimeout(() => {
                  void import("./localDictionary")
                    .then(({ lookupLocalWord }) =>
                      lookupLocalWord(text, requestSignal),
                    )
                    .then((translation) => {
                      if (translation) {
                        resolve({ language: source, translation });
                      }
                    })
                    .catch(() => {});
                }, 10000);
              },
            ),
          ]);
        } finally {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          controller.abort();
        }
      }
      return translateInBrowser(text, source, target, signal);
    }
  }
  const result = await inferNatively(
    { kind: "translation", text, source, target },
    signal,
  );
  if (
    result.language !== source ||
    typeof result.translation !== "string" ||
    !result.translation.trim() ||
    result.translation.length > 10000
  ) {
    throw new Error(
      t("fcboard.the_language_explanation_is_incomplete_please_retry"),
    );
  }
  return { language: source, translation: result.translation };
};

const translateInBrowser = async (
  text: string,
  source: "en" | "zh",
  target: "en" | "zh",
  signal: AbortSignal,
) => {
  const { offlineInference } = await import("./offlineInference");
  // Keep every character while bounding encoder/decoder memory per inference.
  const chunks =
    text.match(/[^。！？.!?\n]{1,80}[。！？.!?\n]?|[。！？.!?\n]/gu) || [];
  if (chunks.join("") !== text) {
    throw new Error(t("fcboard.text_is_empty_or_too_long"));
  }
  const translated: string[] = [];
  for (const chunk of chunks) {
    signal.throwIfAborted();
    if (!chunk.trim()) {
      translated.push(chunk);
      continue;
    }
    const result = await offlineInference(
      { kind: "translation", text: chunk, source, target },
      signal,
    );
    if (
      !Array.isArray(result) ||
      result.length !== 1 ||
      typeof result[0]?.translation_text !== "string" ||
      !result[0].translation_text.trim() ||
      result[0].translation_text.length > 1800
    ) {
      throw new Error(
        t("fcboard.the_language_explanation_is_incomplete_please_retry"),
      );
    }
    translated.push(result[0].translation_text.trim());
  }
  signal.throwIfAborted();
  return {
    language: source,
    translation: translated.join(target === "en" ? " " : ""),
  };
};
