import {
  fourLineFence,
  insideFourLineFence,
} from "@fcboard/fcboard/whiteboardPen";
import { randomId, FONT_FAMILY, getLineHeight } from "@fcboard/common";

import type { FcboardElement } from "@fcboard/element/types";
import type { FcboardElementSkeleton } from "@fcboard/element/transform";

import { layoutBoardText } from "./textLayout";

import type { InkStroke } from "./documents";

type Insertion = NonNullable<InkStroke["insertion"]>;
type WritingPart = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  rectangle: boolean;
  text?: string;
  color?: string;
  fill?: string;
  insertion: Insertion;
  groupIds: readonly string[];
};
export type InsertionWritingTarget = WritingPart & {
  key: string;
  stamp: string;
  index: number;
  hasInk: boolean;
};

export const boardWritingParts = (
  elements: readonly FcboardElement[],
): WritingPart[] =>
  elements.flatMap((element) => {
    const insertion = element.customData?.fcInsertion as Insertion | undefined;
    return !element.isDeleted &&
      insertion &&
      (element.type === "rectangle" ||
        element.type === "text" ||
        insertion.inkCell !== undefined)
      ? [
          {
            id: element.id,
            x: element.x,
            y: element.y,
            width: element.width,
            height: element.height,
            angle: element.angle,
            rectangle: element.type === "rectangle",
            text:
              element.type === "text"
                ? element.originalText || element.text
                : undefined,
            insertion,
            color: element.strokeColor,
            fill: element.backgroundColor,
            groupIds: element.groupIds,
          },
        ]
      : [];
  });

export const documentWritingParts = (
  strokes: readonly InkStroke[],
): WritingPart[] =>
  strokes.flatMap((stroke) => {
    // Owned ink can extend writing, but never defines another node boundary.
    if (!stroke.insertion) {
      return [];
    }
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (const [x, y] of stroke.points) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
    if (!Number.isFinite(left)) {
      return [];
    }
    return [
      {
        id: stroke.id,
        x: left,
        y: top,
        width: right - left,
        height: bottom - top,
        angle: 0,
        rectangle:
          stroke.insertion.inkCell === undefined &&
          !stroke.text &&
          stroke.points.length === 5,
        text: stroke.originalText || stroke.text,
        color: stroke.color,
        fill: stroke.fill ?? "transparent",
        insertion: stroke.insertion,
        groupIds: [stroke.insertion.id],
      },
    ];
  });

const ownsText = (
  target: Pick<InsertionWritingTarget, "insertion" | "index">,
  part: WritingPart,
) =>
  part.text !== undefined &&
  part.insertion.id === target.insertion.id &&
  part.insertion.textIndex === target.index;

export const insertionWritingTargets = (
  parts: readonly WritingPart[],
): InsertionWritingTarget[] =>
  parts.flatMap((part) => {
    if (
      !part.rectangle ||
      !["mindmap", "fourline"].includes(part.insertion.kind) ||
      !Number.isInteger(part.insertion.textIndex) ||
      part.width <= 0 ||
      part.height <= 0
    ) {
      return [];
    }
    const index = part.insertion.textIndex!;
    const runs = parts
      .filter((item) => ownsText({ insertion: part.insertion, index }, item))
      .map((item, position) => {
        const text = item.text || "";
        const source = item.insertion.labelText;
        return {
          text:
            typeof item.insertion.labelPart === "number" &&
            typeof source === "string" &&
            source.trim() === text.trim()
              ? source
              : (position ? " " : "") + text,
          color: item.color || "#333333",
        };
      });
    const text = runs
      .map((run) => run.text)
      .join("")
      .trim()
      .replace(/\s+/g, " ");
    const textRuns = [...(part.insertion.textRuns || [])];
    textRuns[index] = runs;
    return [
      {
        ...part,
        insertion: { ...part.insertion, textRuns },
        text,
        hasInk: parts.some(
          (item) =>
            item.insertion.id === part.insertion.id &&
            item.insertion.inkCell === index,
        ),
        index,
        key: `${part.insertion.id}:${index}`,
        stamp: JSON.stringify([
          part.id,
          part.x,
          part.y,
          part.width,
          part.height,
          part.angle,
          text,
          runs,
        ]),
      },
    ];
  });

const localPoint = (
  target: InsertionWritingTarget,
  point: readonly number[],
) => {
  const cx = target.x + target.width / 2;
  const cy = target.y + target.height / 2;
  const dx = point[0] - cx;
  const dy = point[1] - cy;
  return {
    x:
      cx + dx * Math.cos(target.angle) + dy * Math.sin(target.angle) - target.x,
    y:
      cy - dx * Math.sin(target.angle) + dy * Math.cos(target.angle) - target.y,
  };
};

export const insertionWritingAt = (
  targets: readonly InsertionWritingTarget[],
  point: readonly number[],
) =>
  [...targets].reverse().find((candidate) => {
    const { x, y } = localPoint(candidate, point);
    return x >= 0 && y >= 0 && x <= candidate.width && y <= candidate.height;
  });

/** Ownership starts inside a writing area and is decided once the stroke ends. */
export const insertionWritingForStroke = (
  targets: readonly InsertionWritingTarget[],
  points: readonly (readonly number[])[],
  strokeWidth: number,
) => {
  if (!points.length) {
    return;
  }
  const target =
    insertionWritingAt(targets, points[0]) ||
    [...targets].reverse().find((candidate) => {
      if (
        candidate.insertion.kind === "fourline" ||
        candidate.angle ||
        (!candidate.text && !candidate.hasInk)
      ) {
        return false;
      }
      const { x, y } = localPoint(candidate, points[0]);
      const gap = Math.max(strokeWidth * 3, Math.min(24, candidate.height / 5));
      return (
        x >= 0 &&
        y >= 0 &&
        x <= candidate.width + gap &&
        y <= candidate.height + gap
      );
    });
  if (!target) {
    return;
  }
  if (target.insertion.kind === "fourline") {
    const fence = fourLineFence(target);
    return points.every(([x, y]) => insideFourLineFence(fence, x, y))
      ? {
          target,
          width: target.width,
          height: target.height,
          left: 0,
          top: 0,
          right: 0,
          bottom: 0,
        }
      : undefined;
  }
  const margin = Math.max(2, strokeWidth);
  let left = 0;
  let top = 0;
  let right = 0;
  let bottom = 0;
  for (const point of points) {
    const { x, y } = target.angle
      ? localPoint(target, point)
      : { x: point[0] - target.x, y: point[1] - target.y };
    if (!Number.isFinite(x + y)) {
      return;
    }
    if (target.angle) {
      if (x < -margin || y < -margin || x > target.width || y > target.height) {
        return;
      }
      continue;
    }
    if (x < 0) {
      left = Math.max(left, margin - x);
    }
    if (y < 0) {
      top = Math.max(top, margin - y);
    }
    if (x > target.width) {
      right = Math.max(right, x + margin - target.width);
    }
    if (y > target.height) {
      bottom = Math.max(bottom, y + margin - target.height);
    }
  }
  const width = target.width + left + right;
  const height = target.height + top + bottom;
  if (width > 100000 || height > 100000) {
    return;
  }
  return { target, width, height, left, top, right, bottom };
};

export type WritingGrowth = NonNullable<
  ReturnType<typeof insertionWritingForStroke>
>;

export const insertionWritingTextIds = (
  target: InsertionWritingTarget,
  parts: readonly WritingPart[],
) => parts.filter((part) => ownsText(target, part)).map((part) => part.id);

/** Return one editable text object within the actual, possibly resized/rotated writing surface. */
export const insertionWritingText = (
  target: InsertionWritingTarget,
  input: string,
  color: string,
  sourceIds: string[],
): FcboardElementSkeleton | undefined => {
  const text = [target.text?.trim(), input.trim()]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ");
  if (!input.trim() || text.length > 4000) {
    return;
  }
  const alphabet = target.insertion.kind === "fourline";
  const nativeNode = !!target.insertion.nodeStyles;
  const fontFamily = alphabet
    ? FONT_FAMILY.FactoryHandwriting
    : FONT_FAMILY.Helvetica;
  const inset = alphabet
    ? Math.min(80 * (target.insertion.alphabetScale ?? 1), target.width / 8)
    : Math.min(nativeNode ? 30 : 8, target.width * 0.1);
  const top = target.y + target.height * (alphabet ? 0.13 : 0.1);
  const left = target.x + inset;
  const fontSize =
    target.height *
    (alphabet || nativeNode ? 0.66 / getLineHeight(fontFamily) : 20 / 48);
  const width = target.width;
  const layout = layoutBoardText(
    text,
    fontSize,
    fontFamily,
    {
      left,
      top,
      right: target.x + width - inset,
      bottom: target.y + target.height * 0.88,
    },
    [],
    { x: left, y: top },
    1,
    { mode: "replace" },
  );
  if (!layout) {
    return;
  }
  const cx = target.x + width / 2;
  const cy = target.y + target.height / 2;
  const dx = layout.x + layout.width / 2 - cx;
  const dy = -target.height / 25;
  const x =
    cx +
    dx * Math.cos(target.angle) -
    dy * Math.sin(target.angle) -
    layout.width / 2;
  const y =
    cy +
    dx * Math.sin(target.angle) +
    dy * Math.cos(target.angle) -
    layout.height / 2;
  const textRuns = [...(target.insertion.textRuns || [])];
  textRuns[target.index] = [
    ...(target.text
      ? target.insertion.textRuns?.[target.index] || [
          { text: target.text, color: target.color || color },
        ]
      : []),
    { text: (target.text ? " " : "") + input.trim(), color },
  ];
  return {
    ...layout,
    id: randomId(),
    type: "text",
    x,
    y,
    angle: target.angle as FcboardElement["angle"],
    groupIds: [...target.groupIds],
    strokeColor: color,
    customData: {
      fcGenerated: true,
      fcRecognizedSource: sourceIds,
      fcInsertion: {
        ...target.insertion,
        textRuns,
        origin: { x, y },
        textIndex: target.index,
      },
    },
  };
};
