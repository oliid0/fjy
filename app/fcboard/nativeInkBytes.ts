// Avoid expanding each chunk through the typed array iterator on older
// Android WebViews. Keep argument lists bounded even for long strokes.
export const encodeInkBytes = (values: ArrayBufferView) => {
  const bytes = new Uint8Array(
    values.buffer,
    values.byteOffset,
    values.byteLength,
  );
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(
      Reflect.apply(String.fromCharCode, null, bytes.subarray(i, i + 8192)),
    );
  }
  return btoa(chunks.join(""));
};
