import { Capacitor } from "@capacitor/core";

import { classroomCommands } from "./commands";
import { Classroom as NativeClassroom } from "./native";

const touchPressure = 0.317;
const point = {
  type: "array",
  items: { type: "number", minimum: 0, maximum: 1000 },
  minItems: 2,
  maxItems: 2,
};

export const screenInspect = "ui.screen.inspect";
export const screenTouch = "ui.screen.touch";
export const appScreenPolicy =
  "Use exact native and registered commands for uniquely identifiable objects or controls. If identifying a target requires the visible screen and ui.screen.touch is available, ground the gesture on the current screenshot's frameId or call ui.screen.inspect. Never apply semantic and coordinate actions to the same intended effect. If input was delivered or interrupted, inspect the new screen or semantic state before making another attempt or reporting success.";

export const registerAppScreenCommands = () => {
  if (Capacitor.getPlatform() !== "android") {
    return () => {};
  }
  const frames = new Map<string, number>();
  let gesture: { signal?: AbortSignal; pointers: Set<number> } | undefined;
  const onPointer = (event: Event) => {
    if (!gesture || gesture.signal?.aborted || !event.isTrusted) {
      return;
    }
    const { pointerId, pointerType, pressure } = event as PointerEvent;
    if (
      event.type === "pointerdown" &&
      pointerType === "touch" &&
      Math.abs(pressure - touchPressure) < 0.00001
    ) {
      gesture.pointers.add(pointerId);
    }
    if (gesture.pointers.has(pointerId)) {
      classroomCommands.inheritPointerInteraction(gesture.signal);
      if (event.type === "click" || event.type === "pointercancel") {
        gesture.pointers.delete(pointerId);
      }
    }
  };
  const events = [
    "pointerdown",
    "pointermove",
    "pointerup",
    "pointercancel",
    "click",
    "contextmenu",
  ];
  events.forEach((event) => window.addEventListener(event, onPointer, true));
  const registrations = [
    classroomCommands.register(
      screenInspect,
      "See the complete currently focused Android app window in an actual image. Use for visible UI beyond the registered controls, native dialogs, WebViews and canvas. Its frameId binds coordinates [0,0] at the top left and [1000,1000] at the bottom right of this image. A document or canvas screenshot alone cannot be used for screen touch.",
      async (args) => {
        const signal =
          args.signal instanceof AbortSignal ? args.signal : undefined;
        signal?.throwIfAborted();
        const revision = classroomCommands.revision;
        const frame = await NativeClassroom.inspectAppScreen();
        signal?.throwIfAborted();
        if (classroomCommands.revision !== revision) {
          throw new Error("The screen changed. Inspect it again.");
        }
        frames.set(frame.frameId, revision);
        if (frames.size > 8) {
          frames.delete(frames.keys().next().value!);
        }
        return frame;
      },
      {
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
        returns:
          "The actual screenshot, its pixel size, focused window and single-use frameId.",
      },
    ),
    classroomCommands.register(
      screenTouch,
      "Send a real finger gesture at visible targets in the current app screenshot. Use its frameId and paths in 0–1000 coordinates. One path with a single point taps, durationMs=650 holds, taps=2 double taps. Two or more points in a path swipe or drag. Two paths move two fingers together for pinch, zoom or rotation. Wait for the new screenshot and verify the effect before reporting it. Use app controls only. During voice sessions leave starting microphone recording to the user.",
      async ({ frameId, paths, durationMs, taps, signal }) => {
        const owner = signal instanceof AbortSignal ? signal : undefined;
        owner?.throwIfAborted();
        if (
          typeof frameId !== "string" ||
          frames.get(frameId) !== classroomCommands.revision
        ) {
          throw new Error(
            "The screen changed. Inspect it again before touching.",
          );
        }
        if (gesture) {
          throw new Error("A touch gesture is already in progress.");
        }
        const id = crypto.randomUUID();
        const scope = { signal: owner, pointers: new Set<number>() };
        const cancel = () => {
          void NativeClassroom.cancelAppTouch({ id }).catch(() => {});
        };
        gesture = scope;
        frames.delete(frameId);
        owner?.addEventListener("abort", cancel, { once: true });
        try {
          const receipt = await NativeClassroom.touchAppScreen({
            id,
            frameId,
            paths,
            durationMs,
            taps,
          });
          // Chromium dispatches gestures into the WebView asynchronously.
          await new Promise<void>((resolve) => setTimeout(resolve, 100));
          frames.clear();
          owner?.throwIfAborted();
          return receipt;
        } finally {
          owner?.removeEventListener("abort", cancel);
          if (gesture === scope) {
            gesture = undefined;
          }
        }
      },
      {
        parameters: {
          type: "object",
          properties: {
            frameId: { type: "string" },
            paths: {
              type: "array",
              minItems: 1,
              maxItems: 2,
              items: {
                type: "array",
                minItems: 1,
                maxItems: 128,
                items: point,
              },
            },
            durationMs: { type: "integer", minimum: 32, maximum: 2000 },
            taps: { type: "integer", minimum: 1, maximum: 2 },
          },
          required: ["frameId", "paths"],
          additionalProperties: false,
        },
        returns:
          "A native event dispatch receipt. Inspect the new screen to verify the requested effect.",
      },
    ),
  ];
  return () => {
    events.forEach((event) =>
      window.removeEventListener(event, onPointer, true),
    );
    registrations.forEach((dispose) => dispose());
  };
};
