import { t } from "@fcboard/fcboard/i18n";

export const openRecordingSink = async (mime: () => string) => {
  if (navigator.storage?.getDirectory) {
    const root = await navigator.storage.getDirectory().catch(() => undefined);
    if (root) {
      const name = `fcboard-recording-${crypto.randomUUID()}`;
      const handle = await root.getFileHandle(name, { create: true });
      if (handle.createWritable) {
        const output = await handle.createWritable();
        let closed = false;
        // Copy the file inside Blob storage before removing the temporary entry.
        return {
          append: (blob: Blob) => output.write(blob),
          async finish() {
            await output.close();
            closed = true;
            const file = await handle.getFile();
            const object = URL.createObjectURL(file);
            try {
              const blob = await (await fetch(object)).blob();
              return blob.slice(0, blob.size, mime());
            } finally {
              URL.revokeObjectURL(object);
            }
          },
          async close() {
            if (!closed) {
              await output.abort().catch(() => {});
            }
            await root.removeEntry(name);
          },
        };
      }
      await root.removeEntry(name);
    }
  }
  const chunks: Blob[] = [];
  let length = 0;
  return {
    async append(blob: Blob) {
      length += blob.size;
      if (length > 64 * 1024 * 1024) {
        throw new Error(
          t(
            "fcboard.storage_is_full_or_unavailable_download_the_recording_now_to_keep_it",
          ),
        );
      }
      chunks.push(blob);
    },
    async finish() {
      return new Blob(chunks, { type: mime() });
    },
    async close() {
      chunks.length = 0;
    },
  };
};
