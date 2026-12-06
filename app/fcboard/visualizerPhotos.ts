import { createStore, delMany, set, values } from "idb-keyval";

export type VisualizerPhoto = {
  id: string;
  capturedAt: number;
  width: number;
  height: number;
  image: Blob;
};

const history = createStore("fcboard-visualizer", "photos");
const maxCompositeSize = 3200;

export const readVisualizerPhotos = async () =>
  (await values<VisualizerPhoto>(history)).sort(
    (a, b) => b.capturedAt - a.capturedAt,
  );

export const saveVisualizerPhoto = (photo: VisualizerPhoto) =>
  set(photo.id, photo, history);

export const deleteVisualizerPhotos = (ids: string[]) => delMany(ids, history);

const jpeg = async (canvas: HTMLCanvasElement) => {
  try {
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) =>
          blob ? resolve(blob) : reject(new Error("JPEG unavailable")),
        "image/jpeg",
        0.9,
      );
    });
  } finally {
    canvas.width = canvas.height = 1;
  }
};

export const captureVisualizerPhoto = async (video: HTMLVideoElement) => {
  const { videoWidth, videoHeight } = video;
  if (!videoWidth || !videoHeight) {
    throw new Error("Camera frame unavailable");
  }
  const width = Math.min(videoWidth, Math.floor((videoHeight * 4) / 3));
  const height = Math.min(videoHeight, Math.floor((videoWidth * 3) / 4));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) {
    throw new Error("Canvas unavailable");
  }
  context.drawImage(
    video,
    (videoWidth - width) / 2,
    (videoHeight - height) / 2,
    width,
    height,
    0,
    0,
    width,
    height,
  );
  return {
    id: crypto.randomUUID(),
    capturedAt: Date.now(),
    width,
    height,
    image: await jpeg(canvas),
  };
};

export const composeVisualizerPhotos = async (
  photos: readonly VisualizerPhoto[],
  signal: AbortSignal,
) => {
  signal.throwIfAborted();
  if (photos.length === 1) {
    return photos[0].image;
  }
  const columns = Math.ceil(Math.sqrt(photos.length));
  const rows = Math.ceil(photos.length / columns);
  const { width, height } = photos[0];
  const scale = Math.min(
    1,
    maxCompositeSize / Math.max(width * columns, height * rows),
  );
  const cellWidth = Math.max(1, Math.floor(width * scale));
  const cellHeight = Math.max(1, Math.floor(height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = columns * cellWidth;
  canvas.height = rows * cellHeight;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) {
    throw new Error("Canvas unavailable");
  }
  try {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (const [index, photo] of photos.entries()) {
      signal.throwIfAborted();
      const image = await createImageBitmap(photo.image);
      try {
        signal.throwIfAborted();
        const fit = Math.min(
          cellWidth / image.width,
          cellHeight / image.height,
        );
        const w = image.width * fit;
        const h = image.height * fit;
        context.drawImage(
          image,
          (index % columns) * cellWidth + (cellWidth - w) / 2,
          Math.floor(index / columns) * cellHeight + (cellHeight - h) / 2,
          w,
          h,
        );
      } finally {
        image.close();
      }
    }
    return await jpeg(canvas);
  } finally {
    canvas.width = canvas.height = 1;
  }
};
