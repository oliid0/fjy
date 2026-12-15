import { useEffect, useRef, useState, useLayoutEffect } from "react";
import { exportToBlob } from "@fcboard/fcboard";
import { t } from "@fcboard/fcboard/i18n";

import { boardPageExportOptions, boardCanvasSize } from "./boardExport";

import type { Board } from "./boards";
import type { BoardCanvasSize } from "./boardExport";

// Native RecyclerView creates only visible previews. Serialize exports so opening
// a long book never allocates a canvas for every saved page at once.
let previewExports = Promise.resolve();
const thumbnails = new WeakMap<Board, { size: string; blob: Blob }>();

const keyFor = (board: Board, size: BoardCanvasSize) =>
  `${size.width}/${size.height}/${size.pixelRatio}/${board.updated}`;
const inFlight = new WeakMap<Board, { size: string; result: Promise<Blob> }>();

// The idle producer and the picker join the same export. Never rasterize
// the full-size page or allocate a separate canvas for every card at once.
export const prepareBoardThumbnail = (
  board: Board,
  canvasSize: BoardCanvasSize,
) => {
  const size = keyFor(board, canvasSize);
  const cached = thumbnails.get(board);
  if (cached?.size === size) {
    return Promise.resolve(cached.blob);
  }
  const pending = inFlight.get(board);
  if (pending?.size === size) {
    return pending.result;
  }
  const result = previewExports
    .then(async () => {
      const blob = await exportToBlob({
        ...boardPageExportOptions(
          board,
          canvasSize,
          Math.min(640, Math.max(320, Math.round(216 * canvasSize.pixelRatio))),
        ),
        mimeType: "image/png",
      });
      if (!blob) {
        throw new Error("Empty page preview");
      }
      if (
        inFlight.get(board)?.size === size &&
        keyFor(board, canvasSize) === size
      ) {
        thumbnails.set(board, { size, blob });
      }
      return blob;
    })
    .finally(() => {
      if (inFlight.get(board)?.result === result) {
        inFlight.delete(board);
      }
    });
  inFlight.set(board, { size, result });
  previewExports = result.then(
    () => {},
    () => {},
  );
  return result;
};

export const BoardThumbnail = ({
  board,
  canvasSize = boardCanvasSize(),
}: {
  board: Board;
  canvasSize?: BoardCanvasSize;
}) => {
  const [source, setSource] = useState("");

  const container = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(
    () =>
      typeof IntersectionObserver === "undefined" ||
      thumbnails.get(board)?.size === keyFor(board, canvasSize),
  );
  useEffect(() => {
    const element = container.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry.isIntersecting),
      { root: element.closest(".fc-board-list"), rootMargin: "48px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const { width, height, pixelRatio } = canvasSize;
  useLayoutEffect(() => {
    const size = { width, height, pixelRatio };
    let active = true;
    let url = "";
    if (!visible) {
      setSource("");
      return;
    }
    const cached = thumbnails.get(board);
    const show = (blob: Blob) => {
      if (!active) {
        return;
      }
      url = URL.createObjectURL(blob);
      setSource(url);
    };
    if (cached?.size === keyFor(board, size)) {
      show(cached.blob);
    } else {
      void prepareBoardThumbnail(board, size)
        .then(show)
        .catch(() => {
          if (active) {
            setSource("");
          }
        });
    }
    return () => {
      active = false;
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [
    visible,
    board,
    board.elements,
    board.files,
    board.view,
    board.updated,
    width,
    height,
    pixelRatio,
  ]);
  return (
    <span
      ref={container}
      className="fc-board-thumbnail"
      style={{
        backgroundColor: board.view.viewBackgroundColor || "#ffffff",
        aspectRatio: `${canvasSize.width} / ${canvasSize.height}`,
      }}
    >
      {source && (
        <img
          src={source}
          onError={() => {
            thumbnails.delete(board);
            setSource("");
          }}
          decoding="sync"
          draggable={false}
          alt={t("fcboard.preview_of_name", { name: board.name })}
        />
      )}
    </span>
  );
};
