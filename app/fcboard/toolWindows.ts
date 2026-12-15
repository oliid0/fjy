import { Emitter } from "@fcboard/common/emitter";
import {
  calculatorResourceId,
  documentResourceId,
  mediaResourceId,
  stickyNoteResourceId,
  timerResourceId,
} from "@fcboard/fcboard/interactiveHtml";

import type { InteractiveResource } from "@fcboard/fcboard/interactiveHtml";
import type { SceneProjection } from "@fcboard/fcboard/scene/types";

import { resourcePlacement } from "./resourcePlacement";

export const visualizerResourceId = "builtin-visualizer";

const kinds = new Map<string, Parameters<typeof resourcePlacement>[2]>([
  [calculatorResourceId, "calculator"],
  [documentResourceId, "document"],
  [mediaResourceId, "video"],
  [stickyNoteResourceId, "note"],
  [timerResourceId, "timer"],
  [visualizerResourceId, "lesson"],
]);
export const projectionResourceId = "builtin-live-projection";
export type ProjectionWindow = {
  owner: string;
  video: SceneProjection["video"];
  onDisconnect: () => void;
};

export const isToolWindow = (id?: string) => !!id && kinds.has(id);
type ToolWindow = {
  id: string;
  resource: InteractiveResource;
  bounds: ReturnType<typeof resourcePlacement>;
  projection?: ProjectionWindow;
};
let windows: ToolWindow[] = [];
const changed = new Emitter();
export const watchWindows = (fn: () => void) => changed.on(fn);
export const toolWindows = () => windows;
const publish = (next: ToolWindow[]) => {
  windows = next;
  changed.trigger();
};
// Keep ordinary panels below fullscreen and modal UI. Re-rank only on
// activation, without remounting canvases, media or embedded documents.
export const raiseTool = (target: HTMLElement | null) => {
  if (!target || target.hasAttribute("data-fullscreen")) {
    return;
  }
  const siblings = Array.from(
    document.querySelectorAll<HTMLElement>(
      ".fc-tool-window, .fc-floating-tool:not([data-fullscreen])",
    ),
  ).filter((node) => node !== target && node.style.display !== "none");
  siblings.sort(
    (left, right) => Number(left.style.zIndex) - Number(right.style.zIndex),
  );
  siblings.push(target);
  siblings.forEach((node, index) => {
    node.style.zIndex = String(45 + index);
  });
};

export const focusToolWindow = (id: string) => {
  const item = windows.find((window) => window.id === id);
  if (item && windows.at(-1) !== item) {
    publish([...windows.filter((window) => window !== item), item]);
  }
};
export const closeToolWindow = (id: string) =>
  publish(windows.filter((item) => item.id !== id));
export const updateToolWindow = (
  id: string,
  changes: Partial<Omit<ToolWindow, "id">>,
) =>
  publish(
    windows.map((item) => (item.id === id ? { ...item, ...changes } : item)),
  );
export const toolWindowViewport = (resourceId: string) => {
  const toolbar =
    resourceId === documentResourceId || resourceId === visualizerResourceId
      ? document.querySelector(".fc-unified-toolbar")?.getBoundingClientRect()
      : undefined;
  return {
    left: 0,
    top: 0,
    right: innerWidth,
    bottom:
      toolbar && toolbar.top > 0 && toolbar.height
        ? Math.min(innerHeight, toolbar.top)
        : innerHeight,
  };
};

export const openToolWindow = (
  resource: InteractiveResource,
  placement?: Pick<ToolWindow, "bounds" | "projection">,
) => {
  const existing =
    resource.id !== stickyNoteResourceId &&
    windows.find((item) => item.resource.id === resource.id);
  if (existing) {
    updateToolWindow(existing.id, { resource, ...placement });
    focusToolWindow(existing.id);
    return { ids: [existing.id] };
  }
  const id = crypto.randomUUID();
  const bounds =
    placement?.bounds ??
    resourcePlacement(
      toolWindowViewport(resource.id),
      1,
      resource.media && !resource.media.video
        ? "audio"
        : kinds.get(resource.id),
    );
  publish([
    ...windows,
    { id, bounds, resource, projection: placement?.projection },
  ]);
  return { ids: [id] };
};
export const closePageTools = () =>
  publish(windows.filter(({ resource }) => !resource.media?.video));
