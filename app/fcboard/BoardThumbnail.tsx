import { useEffect, useRef, useState } from "react";
import { exportToBlob } from "@fcboard/fcboard";
import { t } from "@fcboard/fcboard/i18n";

import { boardPageExportOptions, boardCanvasSize } from "./boardExport";

import type { Board } from "./boards";
import type { BoardCanvasSize } from "./boardExport";

// Native RecyclerView creates only visible previews. Serialize exports so opening
// a long book never allocates a canvas for every saved page at once.
let previewExports = Promise.resolve();
const thumbnails = new WeakMap<Board, { size: string; blob: Blob }>();

export const BoardThumbnail = ({
  board,
  canvasSize = boardCanvasSize(),
}: {
  board: Board;
  canvasSize?: BoardCanvasSize;
}) => {
  const [source, setSource] = useState("");
  const [failed, setFailed] = useState(false);
  const container = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === "undefined",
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
  useEffect(() => {
    let active = true;
    let url = "";
    setSource("");
    setFailed(false);
    if (!visible) {
      return;
    }
    const size = `${canvasSize.width}/${canvasSize.height}/${canvasSize.pixelRatio}/${board.updated}`;
    const show = (blob: Blob) => {
      url = URL.createObjectURL(blob);
      setSource(url);
    };
    const cached = thumbnails.get(board);
    if (cached?.size === size) {
      show(cached.blob);
    } else {
      previewExports = previewExports
        .catch(() => {})
        .then(async () => {
          if (!active) {
            return undefined;
          }
          const blob = await exportToBlob({
            ...boardPageExportOptions(
              {
                elements: board.elements,
                files: board.files,
                view: board.view,
              },
              {
                width: canvasSize.width,
                height: canvasSize.height,
                pixelRatio: canvasSize.pixelRatio,
              },
              280,
            ),
            mimeType: "image/png",
          });
          if (!blob) {
            throw new Error("Empty page preview");
          }
          if (active) {
            thumbnails.set(board, { size, blob });
            show(blob);
          }
        })
        .catch(() => {
          if (active) {
            setFailed(true);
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
    canvasSize.width,
    canvasSize.height,
    canvasSize.pixelRatio,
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
      {visible && !source && (
        <span role="status">
          {failed ? board.name : t("labels.loadingScene")}
        </span>
      )}
      {source && (
        <img
          src={source}
          onError={() => {
            thumbnails.delete(board);
            setSource("");
            setFailed(true);
          }}
          decoding="async"
          draggable={false}
          alt={t("fcboard.preview_of_name", { name: board.name })}
        />
      )}
    </span>
  );
};
