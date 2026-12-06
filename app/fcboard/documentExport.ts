import { t } from "@fcboard/fcboard/i18n";

import { documentCanvasBlob } from "./documentReader";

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
