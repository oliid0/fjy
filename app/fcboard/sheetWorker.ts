import { sheetJsWorkbook } from "./sheetJsWorkbook";

import type { DocumentPage } from "./documentReader";
import type { NativeSheetPage } from "./officeSheets";

export type SheetWorkerRequest =
  | { id: number; type: "open"; url: string; size: number }
  | { id: number; type: "page"; index: number };
export type SheetWorkerReply =
  | { id: number; type: "open"; pages: DocumentPage[] }
  | { id: number; type: "page"; data: NativeSheetPage }
  | { id: number; type: "error"; error: string };

const PART_BYTES = 2 * 1024 * 1024;
const loadRanges = async (url: string, size: number) => {
  const buffer = new ArrayBuffer(size);
  const bytes = new Uint8Array(buffer);
  for (let start = 0; start < size; start += PART_BYTES) {
    const end = Math.min(size, start + PART_BYTES) - 1;
    const reply = await fetch(url, {
      headers: { Range: `bytes=${start}-${end}` },
    });
    if (
      reply.status !== 206 ||
      reply.headers.get("Content-Range") !== `bytes ${start}-${end}/${size}`
    ) {
      throw new Error("Incomplete worksheet source");
    }
    const chunk = new Uint8Array(await reply.arrayBuffer());
    if (chunk.length !== end - start + 1) {
      throw new Error("Incomplete worksheet source");
    }
    bytes.set(chunk, start);
  }
  return buffer;
};

let book: Awaited<ReturnType<typeof sheetJsWorkbook>> | undefined;
const send = (reply: SheetWorkerReply) => self.postMessage(reply);
self.addEventListener("message", (event: MessageEvent<SheetWorkerRequest>) => {
  const request = event.data;
  void (async () => {
    if (request.type === "open") {
      book = await sheetJsWorkbook(await loadRanges(request.url, request.size));
      send({ id: request.id, type: "open", pages: book.pages });
    } else if (book) {
      send({
        id: request.id,
        type: "page",
        data: book.rowsForPage(request.index),
      });
    } else {
      throw new Error("Worksheet has not been opened");
    }
  })().catch((failure) =>
    send({ id: request.id, type: "error", error: String(failure) }),
  );
});
