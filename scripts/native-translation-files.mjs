// The native OPUS engine reads two model weights and one tokenizer per direction.
export const nativeTranslationFiles = (manifest) =>
  manifest.files.filter(({ name }) =>
    /(?:\.onnx|\/tokenizer\.json)$/.test(name),
  );
