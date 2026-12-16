import { useEffect, useRef, useState, useLayoutEffect } from "react";
import { isFactoryBrush } from "@fcboard/element/factoryBrush";
import { exportToCanvas } from "@fcboard/fcboard";
import { t } from "@fcboard/fcboard/i18n";

import { boardPageExportOptions, boardCanvasSize } from "./boardExport";

import type { PreviewInk } from "./boardPreview.worker";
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
// Exports are serialized. Create a worker only when a visible ink card
// needs one and release it as soon as the queue drains.
let renderer: Worker | undefined;
const renderInk = async (request: PreviewInk) => {
  const worker = (renderer ||= new Worker(
    new URL("./boardPreview.worker.ts", import.meta.url),
    { type: "module" },
  ));
  const bitmap = await new Promise<ImageBitmap>((resolve, reject) => {
    worker.onmessage = (event: MessageEvent<ImageBitmap>) =>
      resolve(event.data);
    worker.onerror = worker.onmessageerror = reject;
    worker.postMessage(request);
  });
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("No preview canvas");
    }
    context.drawImage(bitmap, 0, 0);
    return canvas;
  } finally {
    bitmap.close();
  }
};

const inFlight = new WeakMap<
  Board,
  {
    size: string;
    result: Promise<HTMLCanvasElement>;
    readers: Set<() => boolean>;
  }
>();

// Visible cards in the page picker and sharing panel join the same export.
export const prepareBoardThumbnail = (
  board: Board,
  canvasSize: BoardCanvasSize,
  visible = () => true,
) => {
  const size = keyFor(board, canvasSize);
  const cached = cachedPreview(board, size);
  if (cached) {
    return Promise.resolve(cached);
  }
  const pending = inFlight.get(board);
  if (pending?.size === size) {
    pending.readers.add(visible);
    return pending.result;
  }
  const readers = new Set([visible]);
  const result = previewExports
    .then(async () => {
      if (![...readers].some((read) => read())) {
        throw new DOMException("Preview closed", "AbortError");
      }
      const options = boardPageExportOptions(
        board,
        canvasSize,
        Math.min(512, Math.max(256, Math.round(216 * canvasSize.pixelRatio))),
      );
      // At card scale pressure stamps are smaller than a pixel. Trace the
      // same points once with the round pen, leaving the saved ink intact.
      const elements = options.elements.map((element) => {
        if (element.type !== "freedraw" || !isFactoryBrush(element)) {
          return element;
        }
        const ink = element.customData!.fcInk!;
        return {
          ...element,
          customData: {
            ...element.customData,
            fcInk: { ...ink, version: 2 as const, pen: "hard" as const },
          },
        };
      });
      let canvas: HTMLCanvasElement | undefined;
      if (
        typeof OffscreenCanvas !== "undefined" &&
        typeof Worker !== "undefined" &&
        !board.view.whiteboardBackground &&
        elements.length &&
        elements.every(
          (el) =>
            el.type === "freedraw" &&
            el.customData?.fcInk?.version === 2 &&
            el.customData.fcInk.pen === "hard" &&
            !el.customData.fcInk.gradient &&
            !el.angle &&
            !el.frameId &&
            el.strokeStyle === "solid" &&
            el.backgroundColor === "transparent",
        )
      ) {
        const frame = options.exportingFrame;
        try {
          canvas = await renderInk({
            ...options.getDimensions(frame.width, frame.height),
            x: frame.x,
            y: frame.y,
            color: board.view.viewBackgroundColor,
            strokes: elements as PreviewInk["strokes"],
          });
        } catch {
          renderer?.terminate();
          renderer = undefined;
        }
      }
      canvas ??= await exportToCanvas({ ...options, elements });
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
  inFlight.set(board, { size, result, readers });
  previewExports = result.then(
    () => {},
    () => {},
  );
  const tail = previewExports;
  void tail.then(() => {
    if (tail === previewExports) {
      renderer?.terminate();
      renderer = undefined;
    }
  });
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
      void prepareBoardThumbnail(board, size, () => active)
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
