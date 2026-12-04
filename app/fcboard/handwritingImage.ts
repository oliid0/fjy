import type { InkInput } from "./digitalInk";

/** Export only the submitted ink, independent of viewport, theme and other writers. */
export const handwritingImage = (ink: InkInput, compact = false) => {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const stroke of ink) {
    for (const [x, y] of stroke) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (![left, top, right, bottom].every(Number.isFinite)) {
    throw new Error("Invalid handwriting bounds");
  }
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);
  const scale = compact
    ? Math.min(6, 960 / Math.max(width, height), 300 / Math.min(width, height))
    : Math.min(3, 1024 / Math.max(width, height));
  const padding = compact
    ? Math.max(
        12,
        Math.min(64, Math.round(Math.min(width, height) * scale * 0.15)),
      )
    : 16;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil((right - left) * scale) + padding * 2;
  canvas.height = Math.ceil((bottom - top) * scale) + padding * 2;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Cannot rasterize handwriting");
  }
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = context.strokeStyle = "#000";
  context.lineWidth = compact
    ? Math.min(width, height) * scale >= 120
      ? 5
      : 3
    : 3;
  context.lineCap = context.lineJoin = "round";
  for (const stroke of ink) {
    const first = stroke[0];
    if (!first) {
      continue;
    }
    context.beginPath();
    const x = (first[0] - left) * scale + padding;
    const y = (first[1] - top) * scale + padding;
    context.moveTo(x, y);
    for (const [px, py] of stroke) {
      context.lineTo(
        (px - left) * scale + padding,
        (py - top) * scale + padding,
      );
    }
    context.stroke();
    context.beginPath();
    context.arc(x, y, context.lineWidth / 2, 0, 2 * Math.PI);
    context.fill();
  }
  return canvas.toDataURL("image/png");
};
