import { t } from "@fcboard/fcboard/i18n";

import { documentBlob, documentCanvasBlob } from "./documentReader";
import { inkBitmap } from "./documents";

import type { DocumentInput } from "./documentInput";
import type { DocumentInk, InkStroke } from "./documents";

export const renderDocumentMarkup = async (html: string) => {
  const measuring = document.createElement("iframe");
  measuring.setAttribute("sandbox", "allow-same-origin");
  measuring.style.cssText =
    "position:fixed;left:-10000px;top:0;width:1000px;height:1px;border:0;visibility:hidden";
  try {
    await new Promise<void>((resolve, reject) => {
      measuring.onload = () => resolve();
      measuring.onerror = () =>
        reject(new Error(t("fcboard.could_not_capture_document")));
      measuring.srcdoc = html;
      document.body.append(measuring);
    });
    const contents = measuring.contentDocument;
    if (!contents) {
      throw new Error(t("fcboard.could_not_capture_document"));
    }
    await contents.fonts.ready;
    await Promise.all(
      [...contents.images].map((image) => image.decode().catch(() => {})),
    );
    const height = Math.max(
      1,
      contents.body.scrollHeight,
      contents.documentElement.scrollHeight,
    );
    const markup = new XMLSerializer().serializeToString(
      contents.documentElement,
    );
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="${height}"><foreignObject width="100%" height="100%">${markup}</foreignObject></svg>`;
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const scale = Math.min(1, 1600 / height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(1000 * scale);
      canvas.height = Math.ceil(height * scale);
      const context = canvas.getContext("2d");
      if (!context) {
        throw new Error(t("fcboard.could_not_capture_document"));
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return { height, image: await documentCanvasBlob(canvas) };
    } finally {
      URL.revokeObjectURL(url);
    }
  } finally {
    measuring.remove();
  }
};

export const documentImagePdf = async (image: Blob, signal: AbortSignal) => {
  const { PDFDocument } = await import("pdf-lib");
  signal.throwIfAborted();
  const pdf = await PDFDocument.create();
  const bytes = await image.arrayBuffer();
  const frame =
    image.type === "image/png"
      ? await pdf.embedPng(bytes)
      : await pdf.embedJpg(bytes);
  pdf.addPage([frame.width, frame.height]).drawImage(frame, {
    x: 0,
    y: 0,
    width: frame.width,
    height: frame.height,
  });
  signal.throwIfAborted();
  return new Blob([Uint8Array.from(await pdf.save())], {
    type: "application/pdf",
  });
};

const inkOverlay = (strokes: InkStroke[], ratio: number) =>
  inkBitmap(strokes, 1000 / ratio, undefined, 0, {
    transparent: true,
    uncropped: true,
    pixelScale: 3,
    maxEdge: 3200,
  });

export const annotatedDocument = async (
  source: DocumentInput,
  ink: DocumentInk,
  extension: "pdf" | "pptx",
  signal: AbortSignal,
) => {
  const original = await documentBlob(source, signal);
  const annotations = Object.entries(ink).filter(
    ([, strokes]) => strokes.length,
  );
  if (!annotations.length) {
    return original;
  }
  signal.throwIfAborted();
  const bytes = await original.arrayBuffer();
  signal.throwIfAborted();
  if (extension === "pptx") {
    const { annotatePresentation } = await import("./presentationAnnotations");
    return annotatePresentation(bytes, annotations, inkOverlay, signal);
  }

  const { degrees, PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
  const pages = pdf.getPages();
  for (const [index, strokes] of annotations) {
    signal.throwIfAborted();
    const page = pages[Number(index)];
    if (!page) {
      throw new Error(t("alerts.couldNotLoadInvalidFile"));
    }
    const media = page.getMediaBox();
    const crop = page.getCropBox();
    const left = Math.max(media.x, crop.x);
    const bottom = Math.max(media.y, crop.y);
    const right = Math.min(media.x + media.width, crop.x + crop.width);
    const top = Math.min(media.y + media.height, crop.y + crop.height);
    const box =
      right > left && top > bottom
        ? { x: left, y: bottom, width: right - left, height: top - bottom }
        : media;
    // PDF.js shows the cropped page after its intrinsic rotation. Map the
    // displayed overlay back into the original page coordinate system.
    const angle = ((page.getRotation().angle % 360) + 360) % 360;
    const quarterTurn = angle === 90 || angle === 270;
    const width = quarterTurn ? box.height : box.width;
    const height = quarterTurn ? box.width : box.height;
    const frame = await inkOverlay(strokes, width / height);
    const image = await pdf.embedPng(await frame.arrayBuffer());
    page.drawImage(image, {
      x: box.x + (angle === 90 || angle === 180 ? box.width : 0),
      y: box.y + (angle === 180 || angle === 270 ? box.height : 0),
      width,
      height,
      rotate: degrees(angle),
    });
  }
  signal.throwIfAborted();
  const output = await pdf.save();
  signal.throwIfAborted();
  return new Blob([Uint8Array.from(output)], { type: "application/pdf" });
};
