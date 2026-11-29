import { FONT_FAMILY } from "@fcboard/common";
import { t } from "@fcboard/fcboard/i18n";
import { pointFrom } from "@fcboard/math";

import type { LocalPoint } from "@fcboard/math";
import type { FcboardElementSkeleton } from "@fcboard/element/transform";

const bad = () => new Error(t("fcboard.invalid_ai_shape_data"));
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const hex = (value: unknown) =>
  typeof value === "string" && /^#[a-f0-9]{3}(?:[a-f0-9]{3})?$/i.test(value);

/** Validate once, then let Excalidraw create geometry, labels and native bindings. */
export const validateShapes = (value: unknown): FcboardElementSkeleton[] => {
  if (!Array.isArray(value) || !value.length || value.length > 160) {
    throw bad();
  }
  const ids = new Set<string>();
  for (const shape of value) {
    if (shape?.id !== undefined) {
      if (
        typeof shape.id !== "string" ||
        !shape.id.trim() ||
        shape.id.length > 120 ||
        ids.has(shape.id)
      ) {
        throw bad();
      }
      ids.add(shape.id);
    }
  }
  return value.map((shape): FcboardElementSkeleton => {
    if (
      !shape ||
      !["rectangle", "ellipse", "diamond", "line", "arrow", "text"].includes(
        shape.type,
      ) ||
      !finite(shape.x) ||
      !finite(shape.y) ||
      Math.abs(shape.x) > 1000000 ||
      Math.abs(shape.y) > 1000000
    ) {
      throw bad();
    }
    for (const key of ["strokeColor", "backgroundColor"]) {
      if (
        shape[key] !== undefined &&
        !hex(shape[key]) &&
        !(key === "backgroundColor" && shape[key] === "transparent")
      ) {
        throw bad();
      }
    }
    for (const [key, min, max] of [
      ["strokeWidth", 1, 30],
      ["opacity", 0, 100],
      ["roughness", 0, 2],
      ["fontSize", 8, 200],
    ] as const) {
      if (
        shape[key] !== undefined &&
        (!finite(shape[key]) || shape[key] < min || shape[key] > max)
      ) {
        throw bad();
      }
    }
    for (const [key, choices] of [
      ["strokeStyle", ["solid", "dashed", "dotted"]],
      ["fillStyle", ["solid", "hachure", "cross-hatch", "zigzag"]],
      ["textAlign", ["left", "center", "right"]],
    ] as const) {
      if (
        shape[key] !== undefined &&
        !choices.some((choice) => choice === shape[key])
      ) {
        throw bad();
      }
    }
    if (
      (shape.fontFamily !== undefined &&
        !Object.values(FONT_FAMILY).includes(shape.fontFamily)) ||
      (shape.fontWeight !== undefined &&
        ![400, 700].includes(shape.fontWeight)) ||
      (shape.name !== undefined &&
        (typeof shape.name !== "string" || shape.name.length > 160))
    ) {
      throw bad();
    }
    const style = Object.fromEntries(
      [
        "strokeColor",
        "backgroundColor",
        "strokeWidth",
        "opacity",
        "roughness",
        "strokeStyle",
        "fillStyle",
        "textAlign",
        "fontSize",
        "fontFamily",
        "fontWeight",
      ]
        .filter((key) => shape[key] !== undefined)
        .map((key) => [key, shape[key]]),
    );
    const base = {
      x: shape.x,
      y: shape.y,
      roughness: 1,
      strokeWidth: 2,
      ...style,
      ...(shape.id ? { id: shape.id } : {}),
      customData: {
        fcGenerated: true,
        ...(shape.name ? { fcAgentName: shape.name } : {}),
      },
    };
    if (shape.type === "text") {
      if (
        typeof shape.text !== "string" ||
        !shape.text.trim() ||
        shape.text.length > 10000
      ) {
        throw bad();
      }
      return {
        ...base,
        type: "text",
        text: shape.text,
        fontSize: shape.fontSize ?? 24,
        fontFamily: shape.fontFamily ?? FONT_FAMILY.Excalifont,
      };
    }
    for (const key of ["width", "height"]) {
      if (
        shape[key] !== undefined &&
        (!finite(shape[key]) || Math.abs(shape[key]) > 1000000)
      ) {
        throw bad();
      }
    }
    if (shape.type === "line" || shape.type === "arrow") {
      if (
        shape.points !== undefined &&
        (!Array.isArray(shape.points) ||
          shape.points.length < 2 ||
          shape.points.length > 2048 ||
          !shape.points.every(
            (p: unknown) =>
              Array.isArray(p) &&
              p.length === 2 &&
              p.every((n) => finite(n) && Math.abs(n) <= 1000000),
          ))
      ) {
        throw bad();
      }
      for (const key of ["start", "end"]) {
        if (
          shape[key] !== undefined &&
          (!shape[key] ||
            typeof shape[key].id !== "string" ||
            !ids.has(shape[key].id))
        ) {
          throw bad();
        }
      }
      for (const key of ["startArrowhead", "endArrowhead"]) {
        if (
          shape[key] !== undefined &&
          shape[key] !== null &&
          !["arrow", "bar", "dot", "triangle"].includes(shape[key])
        ) {
          throw bad();
        }
      }
      return {
        ...base,
        type: shape.type,
        width: shape.width ?? 120,
        height: shape.height ?? 0,
        ...(shape.points
          ? {
              points: shape.points.map(([x, y]: [number, number]) =>
                pointFrom<LocalPoint>(x, y),
              ),
            }
          : {}),
        ...(shape.start ? { start: { id: shape.start.id } } : {}),
        ...(shape.end ? { end: { id: shape.end.id } } : {}),
        ...(shape.startArrowhead !== undefined
          ? { startArrowhead: shape.startArrowhead }
          : {}),
        ...(shape.endArrowhead !== undefined
          ? { endArrowhead: shape.endArrowhead }
          : {}),
      };
    }
    if (
      (shape.width !== undefined && shape.width <= 0) ||
      (shape.height !== undefined && shape.height <= 0)
    ) {
      throw bad();
    }
    if (
      shape.label !== undefined &&
      (typeof shape.label?.text !== "string" ||
        !shape.label.text.trim() ||
        shape.label.text.length > 3000)
    ) {
      throw bad();
    }
    return {
      ...base,
      type: shape.type,
      width: shape.width ?? 120,
      height: shape.height ?? 80,
      ...(shape.label
        ? {
            label: {
              text: shape.label.text,
              fontSize: shape.fontSize ?? 24,
              fontFamily: shape.fontFamily ?? FONT_FAMILY.Excalifont,
            },
          }
        : {}),
    };
  });
};

export const nativeShapeSchema = {
  type: "array",
  minItems: 1,
  maxItems: 160,
  items: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description:
          "Optional local reference used by arrows within this batch; actual IDs are returned.",
      },
      name: { type: "string" },
      type: {
        type: "string",
        enum: ["rectangle", "ellipse", "diamond", "line", "arrow", "text"],
      },
      x: { type: "number" },
      y: { type: "number" },
      width: { type: "number" },
      height: { type: "number" },
      text: { type: "string" },
      fontSize: { type: "number", minimum: 8, maximum: 200 },
      fontFamily: { type: "integer", enum: Object.values(FONT_FAMILY) },
      fontWeight: { type: "integer", enum: [400, 700] },
      strokeColor: { type: "string" },
      backgroundColor: { type: "string" },
      strokeWidth: { type: "number", minimum: 1, maximum: 30 },
      opacity: { type: "number", minimum: 0, maximum: 100 },
      roughness: { type: "number", minimum: 0, maximum: 2 },
      strokeStyle: { type: "string", enum: ["solid", "dashed", "dotted"] },
      fillStyle: {
        type: "string",
        enum: ["solid", "hachure", "cross-hatch", "zigzag"],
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
      start: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      end: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
      label: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
      startArrowhead: {
        type: ["string", "null"],
        enum: ["arrow", "bar", "dot", "triangle", null],
      },
      endArrowhead: {
        type: ["string", "null"],
        enum: ["arrow", "bar", "dot", "triangle", null],
      },
    },
    required: ["type", "x", "y"],
    additionalProperties: false,
  },
};
