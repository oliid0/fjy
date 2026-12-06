import { hostFileTransfer } from "../peer/fileTransferHost.js";

import { peerEndpoint } from "./peerEndpoint";
import {
  hasNearbyTransfer,
  quickTransfer,
  transferWriter,
} from "./fileTransferStorage";

import type { FileHostOptions } from "../peer/peerTypes";
import type { OutgoingFile } from "./fileTransferStorage";

export const openFileTransferRoom = async (
  options: Omit<FileHostOptions, "origin" | "writer" | "outgoing"> & {
    outgoing?: OutgoingFile[];
  },
) => {
  if (!hasNearbyTransfer()) {
    const outgoing = options.outgoing?.map(({ source }) => {
      if (!source) {
        throw new Error("File source is unavailable");
      }
      return source;
    });
    return hostFileTransfer({
      ...options,
      outgoing,
      origin: peerEndpoint,
      writer: transferWriter,
    });
  }
  const session = crypto.randomUUID();
  const passed = quickTransfer.addListener("qrStatus", (event) => {
    if (event.session === session && !options.signal.aborted) {
      options.fail(event.offline);
    }
  });
  const close = () => {
    void passed.then((listener) => listener.remove()).catch(() => {});
    void quickTransfer.qrClose({ session }).catch(() => {});
  };
  options.signal.addEventListener("abort", close, { once: true });
  try {
    await passed;
    options.signal.throwIfAborted();
    const { url } = await quickTransfer.qrStart({
      session,
      origin: peerEndpoint,
      mode: options.outgoing ? "download" : "upload",
      ids: options.outgoing?.map(({ file }) => file.id),
    });
    options.signal.throwIfAborted();
    return url;
  } catch (error) {
    options.signal.removeEventListener("abort", close);
    close();
    throw error;
  }
};
