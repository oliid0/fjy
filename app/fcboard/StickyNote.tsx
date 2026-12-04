import { useRef } from "react";
import { canvasStrokeColor } from "@fcboard/common";
import { ResourceWindow } from "@fcboard/fcboard/components/ResourceWindow";
import { isPalmContact } from "@fcboard/fcboard/eraser/stroke";
import { whiteboardInkStyle } from "@fcboard/fcboard/whiteboardPen";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import type { ComponentProps, PointerEvent } from "react";

type Contact = {
  rect: DOMRect;
  x: number;
  y: number;
  width: number;
  color: string;
  alpha: number;
  erase: boolean;
  dashed: boolean;
};

export const StickyNote = ({
  api,
  title,
  frame,
}: {
  api: FcboardImperativeAPI;
  title: string;
  frame: Omit<ComponentProps<typeof ResourceWindow>, "title" | "children">;
}) => {
  const contacts = useRef(new Map<number, Contact>());
  const draw = (
    canvas: HTMLCanvasElement,
    contact: Contact,
    samples: readonly globalThis.PointerEvent[],
  ) => {
    const context = canvas.getContext("2d");
    if (!context) {
      return;
    }
    const scaleX = canvas.width / contact.rect.width;
    const scaleY = canvas.height / contact.rect.height;
    context.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    context.globalCompositeOperation = contact.erase
      ? "destination-out"
      : "source-over";
    context.strokeStyle = contact.color;
    context.globalAlpha = contact.alpha;
    context.lineWidth = contact.width;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.setLineDash(
      contact.dashed ? [contact.width * 3, contact.width * 2] : [],
    );
    context.beginPath();
    context.moveTo(contact.x, contact.y);
    for (const sample of samples) {
      contact.x = sample.clientX - contact.rect.left;
      contact.y = sample.clientY - contact.rect.top;
      context.lineTo(contact.x, contact.y);
    }
    context.stroke();
  };
  const begin = (event: PointerEvent<HTMLCanvasElement>) => {
    const state = api.getAppState();
    const palm =
      state.palmEraser !== false &&
      isPalmContact(event.nativeEvent, state.palmEraserThreshold ?? 36);
    const side =
      event.pointerType === "pen" &&
      (event.button === 5 || !!(event.buttons & 34));
    if (!palm && !side && event.button > 0) {
      return;
    }
    const erase = palm || side || state.activeTool.type === "eraser";
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      return;
    }
    event.preventDefault();
    canvas.setPointerCapture?.(event.pointerId);
    const style = whiteboardInkStyle(state, event, undefined, 1);
    const contact = {
      rect,
      x: event.clientX - rect.left - 0.01,
      y: event.clientY - rect.top,
      width: erase ? state.eraserSize ?? 60 : style.strokeWidth,
      color: canvasStrokeColor(
        "#f8dc42",
        style.strokeColor,
        state.viewBackgroundColor,
      ),
      alpha: erase ? 1 : style.opacity / 100,
      erase,
      dashed: !erase && style.strokeStyle === "dashed",
    };
    contacts.current.set(event.pointerId, contact);
    draw(canvas, contact, [event.nativeEvent]);
  };
  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    const contact = contacts.current.get(event.pointerId);
    if (contact) {
      const samples = event.nativeEvent.getCoalescedEvents?.();
      draw(
        event.currentTarget,
        contact,
        samples?.length ? samples : [event.nativeEvent],
      );
    }
  };
  const finish = (event: PointerEvent<HTMLCanvasElement>) => {
    contacts.current.delete(event.pointerId);
  };
  return (
    <div className="fc-sticky-note" role="dialog" aria-label={title}>
      <ResourceWindow
        {...frame}
        title={title}
        dragToClose
        dragIcon={<span aria-hidden="true">×</span>}
        minimumSize={{ width: 96, height: 80 }}
      >
        {(close) => (
          <>
            <canvas
              aria-label={title}
              width={1200}
              height={1072}
              onPointerDown={begin}
              onPointerMove={move}
              onPointerUp={finish}
              onPointerCancel={finish}
              onLostPointerCapture={finish}
              onContextMenu={(event) => event.preventDefault()}
            />
            {close}
          </>
        )}
      </ResourceWindow>
    </div>
  );
};
