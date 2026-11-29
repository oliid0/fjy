import { getCommonBounds } from "@fcboard/element";
import { t } from "@fcboard/fcboard/i18n";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import {
  classroomCommands,
  commandObjectIds,
  executeBoardCommand,
} from "./commands";
import { currentSettings, responsesEndpoint } from "./settings";
import { runResponsesAgent } from "./responsesAgent";
import {
  observeBoard,
  boardViewContext,
  boardObservationAfterTools,
} from "./boardObservation";
import { visualMessage } from "./ai";
import { agentContext } from "./agent";
import {
  isPenDrawingSize,
  penDrawingFrame,
  penDrawingSizeSchema,
  readPenDrawing,
} from "./penScene";

import type { ContentRect } from "./placement";
import type { Command } from "./commands";
import type { InkStroke } from "./documents";

type Canvas = {
  viewport: ContentRect;
  scale: number;
  elements: {
    id: string;
    bounds: number[];
    drawing?: { id: string; name: string; part: string };
  }[];
};
const reservations = new WeakMap<
  FcboardImperativeAPI,
  Map<string, { target: string; frame: ContentRect }>
>();

/** A drawing capability, rather than a task-specific recipe or raster generator. */
export const registerPenAgent = (api: FcboardImperativeAPI) =>
  classroomCommands.register(
    "pen.generate",
    "Draw any requested editable pen composition using a streaming Responses drawing agent. args.prompt is the complete visual goal; optional sourceIds reads existing objects as reference, replaceIds revises exactly those objects, bounds={left,top,right,bottom} sets the scene area, and size=[width,height] sets the design aspect ratio for every batch. Named strokes, curves and editable handwritten/print text appear as complete function calls arrive. Returns actual IDs/bounds. Use canvas.ink directly for simple geometry and canvas.text for plain writing.",
    async (args) => {
      if (
        typeof args.prompt !== "string" ||
        !args.prompt.trim() ||
        args.prompt.length > 10000
      ) {
        throw new Error(t("fcboard.invalid_ai_command_please_try_again"));
      }
      const signal =
        args.signal instanceof AbortSignal
          ? args.signal
          : AbortSignal.timeout(90000);
      const surface = () => {
        const doc = classroomCommands.read("document") as
          | { id?: string; page?: number }
          | undefined;
        return JSON.stringify([
          (classroomCommands.read("boards") as { active?: string } | undefined)
            ?.active || api.id,
          doc?.id,
          doc?.page,
        ]);
      };
      const objects = () =>
        (
          classroomCommands.read("document") as
            | { ink?: InkStroke[] }
            | undefined
        )?.ink || api.getSceneElements();
      const target = surface();
      const source = commandObjectIds(args.sourceIds || [], objects(), true);
      const replaced = commandObjectIds(args.replaceIds || [], objects(), true);
      const referenceIds = new Set(
        [...source].filter((id) => !replaced.has(id)),
      );
      const signature = (ids: Set<string>) =>
        JSON.stringify(objects().filter((item) => ids.has(item.id)));
      const referenceVersion = signature(referenceIds);
      const replacementVersion = signature(replaced);
      const owned = new Set<string>(replaced);
      const inserted = new Set<string>();
      let replacedSource = false;
      const current = () =>
        !signal.aborted &&
        surface() === target &&
        signature(referenceIds) === referenceVersion &&
        (replacedSource || signature(replaced) === replacementVersion) &&
        [...inserted].every((id) => objects().some((item) => item.id === id));
      signal.throwIfAborted();
      const canvas = classroomCommands.read("canvas") as Canvas;
      let slots = reservations.get(api);
      if (!slots) {
        slots = new Map();
        reservations.set(api, slots);
      }
      const drawingId = crypto.randomUUID();
      const size = args.size === undefined ? [1000, 700] : args.size;
      if (!isPenDrawingSize(size)) {
        throw new Error(t("fcboard.invalid_annotation_coordinates"));
      }
      const frame = penDrawingFrame(
        size,
        {
          viewport: canvas.viewport,
          scale: canvas.scale,
          obstacles: [
            ...canvas.elements
              .filter((item) => !replaced.has(item.id))
              .map((item) => ({
                left: item.bounds[0],
                top: item.bounds[1],
                right: item.bounds[2],
                bottom: item.bounds[3],
              })),
            ...[...slots.values()]
              .filter((item) => item.target === target)
              .map((item) => item.frame),
          ],
        },
        args.bounds,
      );
      slots.set(drawingId, { target, frame });
      const permitted = (name: string) =>
        [
          "canvas.inspect",
          "canvas.ink",
          "canvas.text",
          "canvas.erase",
          "canvas.move",
          "canvas.resize",
          "canvas.align",
          "canvas.style",
          "canvas.action",
        ].includes(name);
      const dispatch = async (command: Command, owner?: AbortSignal) => {
        signal.throwIfAborted();
        if (!current()) {
          throw new DOMException("Drawing target changed", "AbortError");
        }
        let input = { ...command.args };
        const targets = [
          input.id,
          ...(Array.isArray(input.ids) ? input.ids : []),
          ...(Array.isArray(input.replaceIds) ? input.replaceIds : []),
        ].filter((id): id is string => typeof id === "string");
        if (
          command.name !== "canvas.inspect" &&
          targets.some((id) => !owned.has(id))
        ) {
          throw new Error(
            "Drawing edits must target assigned or already-created object IDs",
          );
        }
        if (command.name === "canvas.ink") {
          const drawing = readPenDrawing(input.drawing);
          if (drawing.size[0] !== size[0] || drawing.size[1] !== size[1]) {
            throw new Error("Reuse the supplied drawing design size");
          }
          input = {
            drawing,
            bounds: frame,
            drawingId,
            select: false,
            ...(!replacedSource && replaced.size
              ? { replaceIds: [...replaced] }
              : {}),
          };
        } else if (command.name === "canvas.text" && !input.id) {
          throw new Error(
            "Use a named text part inside the shared drawing frame",
          );
        } else if (
          !["canvas.inspect", "canvas.text"].includes(command.name) &&
          !targets.length
        ) {
          throw new Error(
            "Supply the actual object IDs returned by the drawing tools",
          );
        }
        const result = await executeBoardCommand(
          { ...command, args: input },
          owner || signal,
        );
        const now = new Set(objects().map((item) => item.id));
        for (const id of owned) {
          if (!now.has(id)) {
            owned.delete(id);
            inserted.delete(id);
          }
        }
        const ids = (result as { ids?: string[] } | undefined)?.ids || [];
        for (const id of ids) {
          if (now.has(id)) {
            owned.add(id);
            inserted.add(id);
          }
        }
        if (command.name === "canvas.ink" && replaced.size) {
          replacedSource = true;
        }
        return result;
      };
      try {
        const visible = await observeBoard(signal, current, {
          sourceIds: [...source],
          capture: true,
        });
        const settings = currentSettings();
        await runResponsesAgent({
          endpoint: responsesEndpoint(settings.endpoint),
          settings: { ...settings, model: settings.ocrModel || settings.model },
          signal,
          current,
          allowed: permitted,
          dispatch,
          verifyToolFailures: true,
          observeAfterTools: boardObservationAfterTools(
            visible,
            signal,
            current,
          ),
          messages: [
            {
              role: "system",
              content:
                "You are the native editable pen capability of a general whiteboard agent. Build the requested composition from real pen paths, Bezier curves, outlines and editable text, not raster images. Use canvas.ink drawing={name,size,parts}; keep the provided size and one coherent layout for the entire composition. Submit small complete named-part batches so they become visible immediately. Every part uses local design coordinates inside size; the runtime maps all batches to the same reserved frame and preserves aspect ratio. Use unique meaningful part names and a consistent drawing name. Text is a text part with a fitting box, fontSize and optional presentation; do not spell words with hundreds of pen segments. For revisions use exact owned IDs from actual tool results. Preserve unrelated objects and requested connections, proportions and labels. Inspect real results and correct local mistakes instead of repeating a successful batch. Do not add progress or completion announcements; finish silently when the drawing is actually present.",
            },
            visualMessage(
              agentContext({
                goal: args.prompt,
                designSize: size,
                frame,
                drawingId,
                referenceIds: [...source],
                replacementIds: [...replaced],
                canvas,
                visible: boardViewContext(visible),
              }),
              visible?.image,
            ),
          ],
        });
        signal.throwIfAborted();
        if (!current() || !inserted.size) {
          throw new Error(
            "Drawing did not commit any visible editable objects",
          );
        }
        const written = objects().filter((item) => inserted.has(item.id));
        const bounds = classroomCommands.has("document.draw")
          ? (classroomCommands.read("canvas") as Canvas).elements
              .filter((item) => inserted.has(item.id))
              .map((item) => item.bounds)
          : [
              getCommonBounds(
                api.getSceneElements().filter((item) => inserted.has(item.id)),
              ),
            ];
        return { ids: written.map((item) => item.id), drawingId, bounds };
      } finally {
        slots.delete(drawingId);
      }
    },
    {
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string" },
          sourceIds: { type: "array", items: { type: "string" } },
          replaceIds: { type: "array", items: { type: "string" } },
          size: penDrawingSizeSchema,
          bounds: {
            type: "object",
            properties: {
              left: { type: "number" },
              top: { type: "number" },
              right: { type: "number" },
              bottom: { type: "number" },
            },
            required: ["left", "top", "right", "bottom"],
            additionalProperties: false,
          },
        },
        required: ["prompt"],
        additionalProperties: false,
      },
      returns:
        "{ids,drawingId,bounds}: actual committed editable objects; no image generation or completion announcement",
    },
  );
