import { useEffect, useRef, useState } from "react";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { t } from "@fcboard/fcboard/i18n";
import { colorToHex } from "@fcboard/common";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";

import { classroomCommands } from "./commands";
import { GIZMO_UNIT, gizmoLayout } from "./factoryGizmoShapes";
import { readWidgets, renderWidget } from "./widgets";

import type { PluginListenerHandle } from "@capacitor/core";

import type { Widget } from "./widgets";

type Viewport = {
  x: number;
  y: number;
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
  document: boolean;
  hidden: boolean;
  selecting: boolean;
};

const boardScope = () =>
  JSON.stringify([
    classroomCommands.revision,
    (classroomCommands.read("boards") as { active?: string } | undefined)
      ?.active,
  ]);

const straightedgeSnapshot = (ruler: Widget, width: number) => {
  const { params, position } = ruler;
  const unit = (params.gizmo?.unit ?? GIZMO_UNIT * params.size) / params.size;
  const minimum = params.gizmo?.layout ? 144 * unit : 400 * GIZMO_UNIT;
  const color = colorToHex(params.solid.stroke || "#ffffff") || "#ffffff";
  const snapshot = {
    id: ruler.id,
    ...position,
    width: gizmoLayout(ruler.kind, params.stretchX).width,
    angle: params.rotation,
    size: params.size,
    layout: params.gizmo?.layout,
    unit,
    density: params.gizmo?.layout
      ? unit / GIZMO_UNIT
      : params.gizmo?.density ?? (window.devicePixelRatio || 1),
    minimum,
    maximum: Math.min(36000, Math.max(minimum, width / params.size - 24)),
    color:
      color.length === 9 ? `#${color.slice(7)}${color.slice(1, 7)}` : color,
  };
  return { ...snapshot, version: JSON.stringify(ruler) };
};

type Snapshot = ReturnType<typeof straightedgeSnapshot>;
type Commit = Pick<
  Snapshot,
  "id" | "version" | "angle" | "x" | "y" | "width"
> & {
  owner: string;
  scope: string;
  request: number;
  delete: boolean;
};
type Layout = {
  owner: string;
  scope: string;
  viewportWidth: number;
  clip: [number, number, number, number];
  zoom: number;
  x: number;
  y: number;
  rulers: Snapshot[];
  label: string;
  rotate: string;
  size: string;
  delete: string;
};

const native = registerPlugin<{
  updateStraightedges(layout: Layout): Promise<void>;
  settleStraightedge(
    options: Pick<Commit, "owner" | "scope" | "id" | "request"> & {
      ruler?: Snapshot;
    },
  ): Promise<void>;
  addListener(
    name: "straightedge",
    listener: (event: Commit) => void,
  ): Promise<PluginListenerHandle>;
}>("FcboardNativeInk");

const layout = (
  api: FcboardImperativeAPI,
  view: Viewport,
  widgets: Widget[],
): Layout => ({
  owner: api.id,
  scope: boardScope(),
  viewportWidth: Math.max(1, window.innerWidth),
  clip: [view.left, view.top, view.left + view.width, view.top + view.height],
  zoom: view.scale,
  x: view.left + view.x,
  y: view.top + view.y,
  rulers: widgets
    .filter((widget) => widget.kind === "ruler")
    .map((widget) => straightedgeSnapshot(widget, view.width / view.scale)),
  label: t("fcboard.ruler"),
  rotate: t("fcboard.rotate_shape"),
  size: t("fcboard.size"),
  delete: t("labels.delete"),
});

const none: ReadonlySet<string> = new Set();

/** Android owns the visual controller after native accepts this scene's rulers. */
export const useNativeStraightedges = (
  api: FcboardImperativeAPI,
  view: Viewport,
  widgets: Widget[],
  reportError: (error: string) => void,
) => {
  const [presented, setPresented] = useState(none);
  const [scope, setScope] = useState(boardScope);
  const publish = useRef<((layout: Layout) => void) | undefined>(undefined);
  const supported =
    Capacitor.getPlatform() === "android" && !!api.setNativeGizmos;
  useEffect(() => {
    if (!supported) {
      return;
    }
    let live = true;
    let revision = 0;
    let current = none;
    let activeLayout: Layout | undefined;
    let installed = Promise.resolve();
    let listener: Promise<PluginListenerHandle> | undefined;
    const present = (ids: ReadonlySet<string>) => {
      if (
        current.size === ids.size &&
        [...current].every((id) => ids.has(id))
      ) {
        return;
      }
      current = ids;
      api.setNativeGizmos?.(ids.size ? ids : undefined);
      setPresented(ids);
    };
    const commit = async (event: Commit) => {
      if (
        !live ||
        event.owner !== api.id ||
        event.scope !== activeLayout?.scope
      ) {
        return;
      }
      const fresh = () =>
        event.scope === boardScope() && !classroomCommands.has("document.draw");
      let ruler = fresh()
        ? readWidgets(api).find(
            ({ id, kind }) => id === event.id && kind === "ruler",
          )
        : undefined;
      const sceneWidth =
        (activeLayout.clip[2] - activeLayout.clip[0]) / activeLayout.zoom;
      try {
        if (
          ruler &&
          event.version === straightedgeSnapshot(ruler, sceneWidth).version
        ) {
          if (event.delete) {
            await classroomCommands.execute({
              name: "tools.delete",
              args: { id: ruler.id },
            });
            ruler = undefined;
          } else if (
            [event.x, event.y, event.angle, event.width].every(
              Number.isFinite,
            ) &&
            event.width > 0 &&
            event.width <= 36000 &&
            Math.abs(event.angle) <= 180
          ) {
            const next = {
              ...ruler,
              position: { x: event.x, y: event.y },
              params: {
                ...ruler.params,
                rotation: event.angle,
                stretchX: event.width / 360,
              },
            };
            renderWidget(api, next, true, { exact: true });
            ruler = next;
          }
        }
      } catch (failure) {
        if (live && fresh()) {
          reportError(String(failure));
        }
      } finally {
        if (live) {
          await native
            .settleStraightedge({
              owner: api.id,
              scope: event.scope,
              id: event.id,
              request: event.request,
              ruler:
                ruler && fresh()
                  ? straightedgeSnapshot(ruler, sceneWidth)
                  : undefined,
            })
            .catch((failure) => reportError(String(failure)));
        }
      }
    };
    const send = (next: Layout) => {
      if (!activeLayout?.rulers.length && !next.rulers.length) {
        return;
      }
      activeLayout = next;
      const stamp = ++revision;
      installed = installed
        .then(async () => {
          if (stamp !== revision) {
            return;
          }
          // The native controller is interactive only once its commit listener exists.
          listener ??= native.addListener(
            "straightedge",
            (event) => void commit(event),
          );
          await listener;
          if (stamp !== revision) {
            return;
          }
          await native.updateStraightedges(next);
          if (live && stamp === revision) {
            present(new Set(next.rulers.map(({ id }) => id)));
          }
        })
        .catch((failure) => {
          if (live && stamp === revision) {
            activeLayout = undefined;
            present(none);
            console.warn("Native straightedge unavailable", failure);
          }
        });
    };
    publish.current = send;
    const clear = () => {
      if (activeLayout?.rulers.length) {
        send({ ...activeLayout, rulers: [] });
      }
    };
    const stop = classroomCommands.onInvalidate(() => {
      clear();
      setScope(boardScope());
    });
    const stopBoard = classroomCommands.watch("boards", () =>
      setScope(boardScope()),
    );
    return () => {
      live = false;
      clear();
      stop();
      stopBoard();
      publish.current = undefined;
      api.setNativeGizmos?.();
      void installed.finally(() =>
        listener?.then((handle) => handle.remove()).catch(() => {}),
      );
    };
  }, [api, reportError, supported]);

  useEffect(() => {
    if (!supported || !publish.current) {
      return;
    }
    const useNative =
      !view.hidden &&
      !view.selecting &&
      !view.document &&
      !api.getSceneProjection?.() &&
      !document.querySelector(".fc-split-board");
    publish.current(layout(api, view, useNative ? widgets : []));
  }, [api, scope, supported, view, widgets]);
  return presented;
};
