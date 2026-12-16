import { traceFactoryInk } from "@fcboard/element/factoryInk";

import type { FcboardFreeDrawElement } from "@fcboard/element/types";

export type PreviewInk = {
  width: number;
  height: number;
  scale: number;
  x: number;
  y: number;
  color: string;
  strokes: readonly FcboardFreeDrawElement[];
};

self.onmessage = ({ data }: MessageEvent<PreviewInk>) => {
  const { width, height, scale, x, y, color, strokes } = data;
  const surface = new OffscreenCanvas(width, height);
  const context = surface.getContext("2d");
  if (!context) {
    throw new Error("No preview canvas");
  }
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const stroke of strokes) {
    context.setTransform(
      scale,
      0,
      0,
      scale,
      (stroke.x - x) * scale,
      (stroke.y - y) * scale,
    );
    context.strokeStyle = stroke.strokeColor;
    context.globalAlpha = stroke.opacity / 100;
    context.lineWidth = stroke.strokeWidth;
    context.beginPath();
    traceFactoryInk(stroke, context);
    context.stroke();
  }
  const bitmap = surface.transferToImageBitmap();
  self.postMessage(bitmap, { transfer: [bitmap] });
};
