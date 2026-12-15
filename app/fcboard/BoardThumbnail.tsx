import { useEffect, useRef, useState, useLayoutEffect } from "react";
import { exportToCanvas } from "@fcboard/fcboard";
import { t } from "@fcboard/fcboard/i18n";

import { boardPageExportOptions, boardCanvasSize } from "./boardExport";

import type { Board } from "./boards";
import type { BoardCanvasSize } from "./boardExport";

// Native RecyclerView creates only visible previews. Serialize exports so opening
// a long book never allocates a canvas for every saved page at once.
let previewExports = Promise.resolve();
// Keep decoded pixels, without retaining boards, their files or scene history.
const tokens = new WeakMap<Board, symbol>();
const previews = new Map<symbol, { size: string; canvas: HTMLCanvasElement }>();
const maxPixels = 3 * 1024 * 1024;
let pixels = 0;
const cachedPreview = (board: Board, size: string) => {
  const token = tokens.get(board);
  const preview = token && previews.get(token);
  if (!token || preview?.size !== size) {
    return;
  }
  previews.delete(token);
  previews.set(token, preview);
  return preview.canvas;
};
const remember = (board: Board, size: string, canvas: HTMLCanvasElement) => {
  const token = tokens.get(board) ?? Symbol();
  tokens.set(board, token);
  const remove = (key: symbol) => {
    const old = previews.get(key);
    if (old) {
      previews.delete(key);
      pixels -= old.canvas.width * old.canvas.height;
    }
  };
  remove(token);
  previews.set(token, { size, canvas });
  pixels += canvas.width * canvas.height;
  for (const key of previews.keys()) {
    if (pixels <= maxPixels && previews.size <= 24) {
      break;
    }
    remove(key);
  }
};

const keyFor = (board: Board, size: BoardCanvasSize) =>
  `${size.width}/${size.height}/${size.pixelRatio}/${board.updated}`;
const inFlight = new WeakMap<
  Board,
  { size: string; result: Promise<HTMLCanvasElement> }
>();

// The idle producer and the picker join the same export. Never rasterize
// the full-size page or allocate a separate canvas for every card at once.
export const prepareBoardThumbnail = (
  board: Board,
  canvasSize: BoardCanvasSize,
) => {
  const size = keyFor(board, canvasSize);
  const cached = cachedPreview(board, size);
  if (cached) {
    return Promise.resolve(cached);
  }
  const pending = inFlight.get(board);
  if (pending?.size === size) {
    return pending.result;
  }
  const result = previewExports
    .then(async () => {
      const canvas = await exportToCanvas(
        boardPageExportOptions(
          board,
          canvasSize,
          Math.min(512, Math.max(256, Math.round(216 * canvasSize.pixelRatio))),
        ),
      );
      if (
        inFlight.get(board)?.size === size &&
        keyFor(board, canvasSize) === size
      ) {
        remember(board, size, canvas);
      }
      return canvas;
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
  eager = false,
}: {
  board: Board;
  canvasSize?: BoardCanvasSize;
  eager?: boolean;
}) => {
  const container = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(
    () =>
      eager ||
      typeof IntersectionObserver === "undefined" ||
      Boolean(cachedPreview(board, keyFor(board, canvasSize))),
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
    const element = container.current;
    if (!visible || !element) {
      return;
    }
    let active = true;
    const size = { width, height, pixelRatio };
    const show = (canvas: HTMLCanvasElement) => {
      if (!active) {
        return;
      }
      // A share picker and the page list may display the same page.
      const preview = canvas.parentNode
        ? document.createElement("canvas")
        : canvas;
      if (preview !== canvas) {
        preview.width = canvas.width;
        preview.height = canvas.height;
        preview.getContext("2d")?.drawImage(canvas, 0, 0);
      }
      preview.setAttribute("role", "img");
      preview.setAttribute(
        "aria-label",
        t("fcboard.preview_of_name", { name: board.name }),
      );
      element.appendChild(preview);
    };
    const cached = cachedPreview(board, keyFor(board, size));
    if (cached) {
      show(cached);
    } else {
      void prepareBoardThumbnail(board, size)
        .then(show)
        .catch(() => {
          if (active) {
            element.textContent = board.name;
          }
        });
    }
    return () => {
      active = false;
      element.textContent = "";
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
        paddingTop: `${String((100 * height) / width)}%`,
      }}
    />
  );
};
