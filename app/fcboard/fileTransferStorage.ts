import { Capacitor, registerPlugin } from "@capacitor/core";
import { fileOpen, fileSave } from "browser-fs-access";
import { createStore, delMany, entries, get, set } from "idb-keyval";

import {
  browserFileSource,
  transferManifest,
} from "../peer/fileTransferWire.js";

import type { PluginListenerHandle } from "@capacitor/core";
import type {
  TransferFile,
  TransferSource,
  TransferWriter,
} from "../peer/peerTypes";
import type { NativeDocumentInput } from "./documentInput";

export type ReceivedFile = TransferFile & { modified: number; uri?: string };
export type OutgoingFile = {
  file: TransferFile;
  preview?: string;
  source?: TransferSource;
};
export type NearbyPeer = { id: string; name: string; protocol: string };
export type TransferEvent = {
  id: string;
  size: number;
  offset: number;
  count: number;
} & (
  | { kind: "offer"; files: TransferFile[]; name: string; pin?: string }
  | { kind: "received"; file: ReceivedFile }
  | { kind: "progress" | "done" | "error" | "cancelled" }
  | { kind: "sending"; pin?: string }
);

export const quickTransfer = registerPlugin<{
  start(request: { receiving: boolean; discovering: boolean }): Promise<void>;
  bluetooth(): Promise<{ granted: boolean }>;
  stop(): Promise<void>;
  release(): Promise<void>;
  peers(): Promise<{ peers: NearbyPeer[] }>;
  answer(request: { id: string; accept: boolean }): Promise<void>;
  send(request: { peer: string; ids: string[]; pin?: string }): Promise<void>;
  share(request: { ids: string[] }): Promise<void>;
  pick(): Promise<{ files?: (ReceivedFile & { uri: string })[] }>;
  qrStart(request: {
    session: string;
    origin: string;
    mode: "upload" | "download";
    ids?: string[];
  }): Promise<{ url: string }>;
  qrClose(request: { session: string }): Promise<void>;
  history(): Promise<{ files: ReceivedFile[] }>;
  delete(request: { ids: string[] }): Promise<void>;
  save(request: { ids: string[] }): Promise<{ saved: boolean }>;
  document(request: { id: string }): Promise<NativeDocumentInput>;
  playback(request: { id: string; mime: string }): Promise<{ key: string }>;
  addListener(
    event: "qrStatus",
    callback: (event: { session: string; offline: boolean }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "transfer",
    callback: (event: TransferEvent) => void,
  ): Promise<PluginListenerHandle>;
}>("FcboardQuickTransfer");

type DirectoryPicker = (options: {
  mode: "readwrite";
}) => Promise<FileSystemDirectoryHandle>;
const browser = window as Window & { showDirectoryPicker?: DirectoryPicker };
const history = createStore("fcboard-file-transfer", "received");
type StoredFile = ReceivedFile & { blob: Blob };
const cancelled = (error: unknown) =>
  error instanceof Error && error.name === "AbortError";
export const hasNearbyTransfer = () => Capacitor.getPlatform() === "android";

export const transferHistory = async (): Promise<ReceivedFile[]> =>
  hasNearbyTransfer()
    ? (await quickTransfer.history()).files
    : (await entries<string, StoredFile>(history))
        .map(([, { blob: _, ...file }]) => file)
        .sort((left, right) => right.modified - left.modified);

export const deleteTransfers = async (files: ReceivedFile[]) => {
  const ids = files.map((file) => file.id);
  if (hasNearbyTransfer()) {
    await quickTransfer.delete({ ids });
  } else {
    await delMany(ids, history);
  }
};

export const readTransfer = async (file: ReceivedFile): Promise<File> => {
  let blob: Blob | undefined;
  if (file.uri) {
    const response = await fetch(Capacitor.convertFileSrc(file.uri));
    if (response.ok) {
      blob = await response.blob();
    }
  } else {
    blob = (await get<StoredFile>(file.id, history))?.blob;
  }
  if (!blob || blob.size !== file.size) {
    throw new Error("The received file is unavailable");
  }
  return new File([blob], file.name, {
    type: file.type,
    lastModified: file.modified,
  });
};

export const saveTransfers = async (files: ReceivedFile[]) => {
  if (hasNearbyTransfer()) {
    return (await quickTransfer.save({ ids: files.map((file) => file.id) }))
      .saved;
  }
  try {
    if (files.length > 1 && typeof browser.showDirectoryPicker === "function") {
      const directory = await browser.showDirectoryPicker({
        mode: "readwrite",
      });
      for (const item of files) {
        let name = item.name;
        for (let index = 2; ; index++) {
          try {
            await directory.getFileHandle(name);
            const extension = item.name.lastIndexOf(".");
            name =
              extension > 0
                ? `${item.name.slice(0, extension)} (${index})${item.name.slice(
                    extension,
                  )}`
                : `${item.name} (${index})`;
          } catch (error) {
            if (
              !(error instanceof DOMException && error.name === "NotFoundError")
            ) {
              throw error;
            }
            break;
          }
        }
        const file = await readTransfer(item);
        const handle = await directory.getFileHandle(name, { create: true });
        const writer = await handle.createWritable();
        await file.stream().pipeTo(writer);
      }
    } else {
      for (const item of files) {
        const file = readTransfer(item);
        void file.catch(() => {});
        await fileSave(
          file,
          { fileName: item.name },
          undefined,
          files.length > 1,
        );
      }
    }
    return true;
  } catch (error) {
    if (cancelled(error)) {
      return false;
    }
    throw error;
  }
};

export const chooseTransferFiles = async (): Promise<
  OutgoingFile[] | undefined
> => {
  if (hasNearbyTransfer()) {
    const result = await quickTransfer.pick();
    if (!result.files) {
      return;
    }
    return result.files.map((file) => ({
      file,
      preview: Capacitor.convertFileSrc(file.uri),
    }));
  }
  try {
    const files = await fileOpen({ multiple: true });
    const sources = files.map(browserFileSource);
    transferManifest(sources.map((item) => item.file));
    return sources.map((source, index) => ({
      file: source.file,
      source,
      preview: URL.createObjectURL(files[index]),
    }));
  } catch (error) {
    if (!cancelled(error)) {
      throw error;
    }
  }
};

export const transferWriter = async (
  file: TransferFile,
  completed: (file: ReceivedFile) => void,
): Promise<TransferWriter> => {
  const chunks: ArrayBuffer[] = [];
  return {
    async append(bytes) {
      chunks.push(bytes);
    },
    async finish() {
      const item = { ...file, modified: Date.now(), id: crypto.randomUUID() };
      await set(
        item.id,
        { ...item, blob: new Blob(chunks, { type: file.type }) },
        history,
      );
      chunks.length = 0;
      completed(item);
    },
    abort() {
      chunks.length = 0;
    },
  };
};
