import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";
import { canvasStrokeColor, colorToHex } from "@fcboard/common";
import { ResourceWindow } from "@fcboard/fcboard/components/ResourceWindow";
import { isPalmContact } from "@fcboard/fcboard/eraser/stroke";
import { whiteboardInkStyle } from "@fcboard/fcboard/whiteboardPen";

import type { FcboardImperativeAPI, UIOptions } from "@fcboard/fcboard/types";

import { Classroom } from "./native";

import type { ComponentProps, PointerEvent } from "react";

const noteImage = (canvas: HTMLCanvasElement) =>
  new Promise<string>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("PNG"));
        return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(reader.error);
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.readAsDataURL(blob);
    });
  });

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
  id,
  inkProfile,
  title,
  frame,
}: {
  api: FcboardImperativeAPI;
  id: string;
  inkProfile?: UIOptions["inkProfile"];
  title: string;
  frame: Omit<ComponentProps<typeof ResourceWindow>, "title" | "children">;
}) => {
  const contacts = useRef(new Map<number, Contact>());
  const paper = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState(false);
  const pending = useRef(false);
  const deferredEpoch = useRef<number | undefined>(undefined);
  const handoff = useRef<((epoch: number) => Promise<void>) | undefined>(
    undefined,
  );
  handoff.current = async (epoch) => {
    const canvas = paper.current;
    if (!canvas) {
      return;
    }
    if (pending.current) {
      deferredEpoch.current = epoch;
      return;
    }
    pending.current = true;
    contacts.current.clear();
    setError(false);
    try {
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height) {
        return;
      }
      const state = api.getAppState();
      const style = whiteboardInkStyle(
        state,
        { width: 0, height: 0, pointerType: "touch" },
        inkProfile,
        1,
      );
      const image = await noteImage(canvas);
      if (paper.current !== canvas) {
        return;
      }
      const result = await Classroom.floatNote({
        id,
        epoch,
        dismiss: t("buttons.close"),
        resize: t("fcboard.size"),
        x: box.left,
        y: box.top,
        width: box.width,
        height: box.height,
        viewport: innerWidth,
        image,
        pen: style.strokeWidth,
        alpha: style.opacity / 100,
        color:
          colorToHex(
            canvasStrokeColor(
              "#f8dc42",
              style.strokeColor,
              state.viewBackgroundColor,
            ),
          )?.slice(0, 7) || "#000000",
        dashed: style.strokeStyle === "dashed",
        rubber: state.eraserSize ?? inkProfile?.eraserSize ?? 60,
        erase: state.activeTool.type === "eraser",
        palmEnabled: state.palmEraser !== false,
        palmThreshold:
          state.palmEraserThreshold ?? inkProfile?.palmThreshold ?? 36,
      });
      if (result?.bounds && paper.current === canvas) {
        frame.onCommit(result.bounds);
      }
      if (!result?.image) {
        return;
      }
      const updated = new Image();
      updated.src = result.image;
      await updated.decode();
      const context = canvas.getContext("2d");
      if (paper.current === canvas && context) {
        context.save();
        context.resetTransform();
        context.globalAlpha = 1;
        context.globalCompositeOperation = "copy";
        context.drawImage(updated, 0, 0);
        context.restore();
      }
    } catch {
      if (paper.current === canvas) {
        setError(true);
      }
    } finally {
      pending.current = false;
      const next = deferredEpoch.current;
      deferredEpoch.current = undefined;
      if (next !== undefined && paper.current === canvas) {
        void handoff.current?.(next);
      }
    }
  };
  useEffect(() => {
    if (Capacitor.getPlatform() !== "android") {
      return;
    }
    let mounted = true;
    let allowed = false;
    const listener = Classroom.addListener("noteBackground", ({ epoch }) => {
      if (mounted && allowed) {
        void handoff.current?.(epoch);
      }
    });
    void Classroom.notePermission().then(
      () => {
        allowed = true;
      },
      () => {
        if (mounted) {
          setError(true);
        }
      },
    );
    return () => {
      mounted = false;
      deferredEpoch.current = undefined;
      void listener.then((handle) => handle.remove()).catch(() => {});
      if (pending.current) {
        void Classroom.dismissNote({ id }).catch(() => {});
      }
    };
  }, [id]);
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
    if (pending.current) {
      return;
    }
    const state = api.getAppState();
    const palm =
      state.palmEraser !== false &&
      isPalmContact(
        event.nativeEvent,
        state.palmEraserThreshold ?? inkProfile?.palmThreshold ?? 36,
      );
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
    setError(false);
    event.preventDefault();
    canvas.setPointerCapture?.(event.pointerId);
    const style = whiteboardInkStyle(state, event, inkProfile, 1);
    const contact = {
      rect,
      x: event.clientX - rect.left - 0.01,
      y: event.clientY - rect.top,
      width: erase
        ? state.eraserSize ?? inkProfile?.eraserSize ?? 60
        : style.strokeWidth,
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
    const contact = contacts.current.get(event.pointerId);
    if (
      contact &&
      event.type === "pointerup" &&
      (event.clientX - contact.rect.left !== contact.x ||
        event.clientY - contact.rect.top !== contact.y)
    ) {
      draw(event.currentTarget, contact, [event.nativeEvent]);
    }
    contacts.current.delete(event.pointerId);
  };
  return (
    <div className="fc-sticky-note" role="dialog" aria-label={title}>
      <ResourceWindow
        {...frame}
        title={title}
        dragToClose
        dragIcon={
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path
              d="M5 5L13 13M13 5L5 13"
              stroke="#393018"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        }
        minimumSize={{ width: 96, height: 80 }}
      >
        {(close) => (
          <>
            <canvas
              ref={paper}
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
            {error && (
              <span className="fc-note-error" role="alert">
                {t("fcboard.float_note_failed")}
              </span>
            )}
            {close}
          </>
        )}
      </ResourceWindow>
    </div>
  );
};
