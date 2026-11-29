import { pointFrom } from "@fcboard/math";

import { t } from "@fcboard/fcboard/i18n";

import type { LocalPoint } from "@fcboard/math";
import type { FcboardElementSkeleton } from "@fcboard/element/transform";

import { shapeInk } from "./documents";
import { findVisibleContentPosition } from "./placement";

import type { ContentRect } from "./placement";

type Point = [number, number];
export type DrawingIdentity = { id: string; name: string; part: string };
type PenPart = {
  name: string;
  type: "path" | "bezier" | "line" | "arrow" | "ellipse" | "rectangle" | "text";
  points?: Point[];
  box?: [number, number, number, number];
  text?: string;
  fontSize?: number;
  presentation?: "match" | "handwritten" | "text";
  closed?: boolean;
  color?: string;
  width?: number;
  opacity?: number;
};
export type PenDrawing = { name: string; size: Point; parts: PenPart[] };
const invalid = () =>
  new Error(t("fcboard.invalid_ai_command_please_try_again"));
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const point = (value: unknown): value is Point =>
  Array.isArray(value) && value.length === 2 && value.every(finite);
export const isPenDrawingSize = (value: unknown): value is Point =>
  point(value) && value.every((length) => length > 0 && length <= 4096);

/** Domain-independent vector scene: no task keywords, executable code or image objects. */
export const readPenDrawing = (value: unknown): PenDrawing => {
  if (!value || typeof value !== "object") {
    throw invalid();
  }
  const scene = value as PenDrawing;
  if (
    typeof scene.name !== "string" ||
    !scene.name.trim() ||
    scene.name.length > 120 ||
    !isPenDrawingSize(scene.size) ||
    !Array.isArray(scene.parts) ||
    !scene.parts.length ||
    scene.parts.length > 200
  ) {
    throw invalid();
  }
  const names = new Set<string>();
  let count = 0;
  for (const part of scene.parts) {
    if (
      !part ||
      typeof part.name !== "string" ||
      !part.name.trim() ||
      part.name.length > 120 ||
      names.has(part.name) ||
      ![
        "path",
        "bezier",
        "line",
        "arrow",
        "ellipse",
        "rectangle",
        "text",
      ].includes(part.type) ||
      (part.closed !== undefined && typeof part.closed !== "boolean") ||
      (part.color !== undefined &&
        (typeof part.color !== "string" ||
          !/^#[a-f0-9]{3}(?:[a-f0-9]{3})?$/i.test(part.color))) ||
      (part.width !== undefined &&
        (!finite(part.width) || part.width < 1 || part.width > 30)) ||
      (part.opacity !== undefined &&
        (!finite(part.opacity) || part.opacity < 0 || part.opacity > 100))
    ) {
      throw invalid();
    }
    names.add(part.name);
    const inside = ([x, y]: Point) =>
      x >= 0 && y >= 0 && x <= scene.size[0] && y <= scene.size[1];
    if (["path", "bezier", "line", "arrow"].includes(part.type)) {
      if (
        !Array.isArray(part.points) ||
        part.points.length < 2 ||
        part.points.length > 2048 ||
        !part.points.every((p) => point(p) && inside(p)) ||
        (count += part.points.length) > 20000 ||
        (part.type === "bezier" &&
          (part.points.length < 4 || (part.points.length - 1) % 3 !== 0))
      ) {
        throw invalid();
      }
    } else {
      const box = part.box;
      if (
        !Array.isArray(box) ||
        box.length !== 4 ||
        !box.every(finite) ||
        box[2] <= 0 ||
        box[3] <= 0 ||
        !inside([box[0], box[1]]) ||
        !inside([box[0] + box[2], box[1] + box[3]])
      ) {
        throw invalid();
      }
      if (
        part.type === "text" &&
        (typeof part.text !== "string" ||
          !part.text.trim() ||
          part.text.length > 3000 ||
          (part.fontSize !== undefined &&
            (!finite(part.fontSize) ||
              part.fontSize < 8 ||
              part.fontSize > 200)) ||
          (part.presentation !== undefined &&
            !["match", "handwritten", "text"].includes(part.presentation)))
      ) {
        throw invalid();
      }
    }
  }
  return scene;
};

export const penDrawingFrame = (
  size: Point,
  context: { viewport: ContentRect; obstacles: ContentRect[]; scale: number },
  requested?: unknown,
): ContentRect => {
  const { viewport, obstacles, scale } = context;
  let frame: ContentRect;
  if (requested !== undefined) {
    frame = requested as ContentRect;
    if (
      !frame ||
      ![frame.left, frame.top, frame.right, frame.bottom].every(finite) ||
      frame.right <= frame.left ||
      frame.bottom <= frame.top
    ) {
      throw invalid();
    }
  } else {
    const ratio = Math.min(
      Math.min((viewport.right - viewport.left) * 0.55, 640 / scale) / size[0],
      Math.min((viewport.bottom - viewport.top) * 0.65, 440 / scale) / size[1],
    );
    const extent = { width: size[0] * ratio, height: size[1] * ratio };
    const origin = findVisibleContentPosition(
      {
        x: (viewport.left + viewport.right - extent.width) / 2,
        y: (viewport.top + viewport.bottom - extent.height) / 2,
      },
      extent,
      viewport,
      obstacles,
      12 / scale,
    );
    if (!origin) {
      throw new Error(
        t(
          "fcboard.there_is_not_enough_visible_space_leave_some_room_for_writing",
        ),
      );
    }
    frame = {
      left: origin.x,
      top: origin.y,
      right: origin.x + extent.width,
      bottom: origin.y + extent.height,
    };
  }
  return frame;
};

/** Fit one common coordinate frame, preserving circles, proportions and relative labels. */
export const compilePenDrawing = (
  value: unknown,
  context: { viewport: ContentRect; obstacles: ContentRect[]; scale: number },
  requested?: unknown,
) => {
  const scene = readPenDrawing(value);
  const frame = penDrawingFrame(scene.size, context, requested);
  const ratio = Math.min(
    (frame.right - frame.left) / scene.size[0],
    (frame.bottom - frame.top) / scene.size[1],
  );
  const x = (frame.left + frame.right - scene.size[0] * ratio) / 2;
  const y = (frame.top + frame.bottom - scene.size[1] * ratio) / 2;
  const map = ([a, b]: Point): Point => [x + a * ratio, y + b * ratio];
  const id = crypto.randomUUID();
  const batches = scene.parts.map((part) => {
    let args: Record<string, unknown>;
    if (part.type === "text") {
      args = {
        labels: [
          {
            text: part.text,
            position: map([part.box![0], part.box![1]]),
            fontSize: Math.max(8, Math.min(200, (part.fontSize ?? 48) * ratio)),
            maxWidth: part.box![2] * ratio,
            presentation: part.presentation,
          },
        ],
      };
    } else {
      let points = part.points;
      if (["line", "arrow", "ellipse", "rectangle"].includes(part.type)) {
        const box = part.box;
        const shape: FcboardElementSkeleton =
          part.type === "line" || part.type === "arrow"
            ? {
                id: crypto.randomUUID(),
                type: part.type,
                x: 0,
                y: 0,
                points: part.points!.map(([x, y]) =>
                  pointFrom<LocalPoint>(x, y),
                ),
              }
            : {
                id: crypto.randomUUID(),
                type: part.type as "ellipse" | "rectangle",
                x: box![0],
                y: box![1],
                width: box![2],
                height: box![3],
              };
        points = shapeInk(shape, "").points;
      }
      args = {
        [part.type === "bezier" ? "curves" : "strokes"]: [points!.map(map)],
        closed: part.closed,
      };
    }
    const identity: DrawingIdentity = { id, name: scene.name, part: part.name };
    return {
      identity,
      args: {
        ...args,
        color: part.color,
        width: part.width,
        opacity: part.opacity,
      },
    };
  });
  return { batches, frame, name: scene.name };
};

export const penDrawingSizeSchema = {
  type: "array",
  items: { type: "number", exclusiveMinimum: 0, maximum: 4096 },
  minItems: 2,
  maxItems: 2,
  description:
    "Design width/height shared by every part. The aspect ratio is preserved.",
};

export const penDrawingSchema = {
  type: "object",
  properties: {
    name: {
      type: "string",
      description: "A stable descriptive name for this drawing.",
    },
    size: penDrawingSizeSchema,
    parts: {
      type: "array",
      minItems: 1,
      maxItems: 200,
      items: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "Unique part name for later inspection and editing.",
          },
          type: {
            type: "string",
            enum: [
              "path",
              "bezier",
              "line",
              "arrow",
              "ellipse",
              "rectangle",
              "text",
            ],
          },
          points: {
            type: "array",
            items: {
              type: "array",
              items: { type: "number" },
              minItems: 2,
              maxItems: 2,
            },
          },
          box: {
            type: "array",
            items: { type: "number" },
            minItems: 4,
            maxItems: 4,
            description:
              "[x,y,width,height] for ellipse/rectangle/text, entirely inside size.",
          },
          text: { type: "string" },
          fontSize: { type: "number", minimum: 8, maximum: 200 },
          presentation: {
            type: "string",
            enum: ["match", "handwritten", "text"],
          },
          closed: { type: "boolean" },
          color: { type: "string" },
          width: { type: "number", minimum: 1, maximum: 30 },
          opacity: { type: "number", minimum: 0, maximum: 100 },
        },
        required: ["name", "type"],
        additionalProperties: false,
      },
    },
  },
  required: ["name", "size", "parts"],
  additionalProperties: false,
};
