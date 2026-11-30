import { nativeDocumentUrl } from "./documentInput";

import type { NativeDocumentInput } from "./documentInput";
import type { SheetWorkerReply, SheetWorkerRequest } from "./sheetWorker";

type Pending = {
  settle: (reply: SheetWorkerReply) => void;
  reject: (failure: unknown) => void;
};

export const openNativeWorkbook = async (source: NativeDocumentInput) => {
  const worker = new Worker(new URL("./sheetWorker.ts", import.meta.url), {
    type: "module",
  });
  const pending = new Map<number, Pending>();
  let count = 0;
  const close = (
    failure = new DOMException("Workbook closed", "AbortError"),
  ) => {
    worker.terminate();
    for (const request of pending.values()) {
      request.reject(failure);
    }
    pending.clear();
  };
  worker.onmessage = ({ data }: MessageEvent<SheetWorkerReply>) => {
    const request = pending.get(data.id);
    if (data.type === "error") {
      request?.reject(new Error(data.error));
    } else {
      request?.settle(data);
    }
  };
  worker.onerror = () =>
    close(new DOMException("Worksheet renderer failed", "DataError"));

  const run = <T extends Exclude<SheetWorkerReply, { type: "error" }>["type"]>(
    options: Omit<Extract<SheetWorkerRequest, { type: T }>, "id">,
    signal?: AbortSignal,
  ): Promise<Extract<SheetWorkerReply, { type: T }>> =>
    new Promise((resolve, reject) => {
      signal?.throwIfAborted();
      const id = ++count;
      const cleanup = () => {
        pending.delete(id);
        signal?.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        reject(signal?.reason);
      };
      pending.set(id, {
        settle: (value) => {
          cleanup();
          resolve(value as Extract<SheetWorkerReply, { type: T }>);
        },
        reject: (failure) => {
          cleanup();
          reject(failure);
        },
      });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        worker.postMessage({ ...options, id });
      } catch (failure) {
        cleanup();
        reject(failure);
      }
    });

  try {
    const { pages } = await run<"open">({
      type: "open",
      url: nativeDocumentUrl(source),
      size: source.size,
    });
    return {
      pages,
      page: async (index: number, signal?: AbortSignal) =>
        (await run<"page">({ type: "page", index }, signal)).data,
      close: () => close(),
    };
  } catch (failure) {
    close();
    throw failure;
  }
};
