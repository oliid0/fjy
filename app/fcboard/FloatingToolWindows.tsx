import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { stickyNoteResourceId } from "@fcboard/fcboard/interactiveHtml";
import { InteractiveResourceFrame } from "@fcboard/fcboard/components/InteractiveResourceFrame";

import type { ResourceWindowBounds } from "@fcboard/fcboard/components/ResourceWindow";
import type { FcboardImperativeAPI, UIOptions } from "@fcboard/fcboard/types";

import { StickyNote } from "./StickyNote";
import { Visualizer } from "./Visualizer";
import { ProjectionPlayback } from "./ProjectionPlayback";
import { classroomCommands } from "./commands";
import {
  closePageTools,
  closeToolWindow,
  focusToolWindow,
  raiseTool,
  toolWindows,
  toolWindowViewport,
  updateToolWindow,
  visualizerResourceId,
  watchWindows,
} from "./toolWindows";

export const ToolWindows = ({
  api,
  inkProfile,
}: {
  api: FcboardImperativeAPI;
  inkProfile?: UIOptions["inkProfile"];
}) => {
  const windows = useSyncExternalStore(watchWindows, toolWindows);
  useEffect(() => {
    const board = () =>
      (classroomCommands.read("boards") as { active?: string } | undefined)
        ?.active;
    let previous = board();
    return classroomCommands.watch("boards", () => {
      const active = board();
      if (active && previous && previous !== active) {
        closePageTools();
      }
      previous = active;
    });
  }, []);
  const front = windows.at(-1)?.id;
  useLayoutEffect(() => {
    if (front) {
      raiseTool(document.getElementById(`fc-window-${front}`));
    }
  }, [front]);
  const mounted = windows
    .filter(({ projection }) => !projection || projection.owner === api.id)
    .sort((left, right) => left.id.localeCompare(right.id));
  return (
    <div style={{ display: "contents" }}>
      {mounted.map(({ id, bounds, resource, projection }) => {
        const frame = {
          bounds,
          viewport: toolWindowViewport(resource.id),
          onCommit: (bounds: ResourceWindowBounds) =>
            updateToolWindow(id, { bounds }),
          onClose: () => closeToolWindow(id),
        };
        return (
          <div
            key={id}
            className="fc-tool-window"
            id={`fc-window-${id}`}
            onPointerDownCapture={(event) => {
              raiseTool(event.currentTarget);
              focusToolWindow(id);
            }}
            style={{
              position: "fixed",
              zIndex: 45,
              pointerEvents: projection ? "none" : "auto",
              left: bounds.x,
              top: bounds.y,
              width: bounds.width,
              height: bounds.height,
            }}
          >
            {projection ? (
              <ProjectionPlayback
                api={api}
                title={resource.title}
                projection={projection}
                frame={frame}
              />
            ) : resource.id === stickyNoteResourceId ? (
              <StickyNote
                id={id}
                inkProfile={inkProfile}
                api={api}
                title={resource.title}
                frame={frame}
              />
            ) : resource.id === visualizerResourceId ? (
              <Visualizer api={api} title={resource.title} frame={frame} />
            ) : (
              <InteractiveResourceFrame
                objectId={id}
                surface="whiteboard"
                resource={resource}
                onResourceChange={(resource) =>
                  updateToolWindow(id, { resource })
                }
                window={frame}
              />
            )}
          </div>
        );
      })}
    </div>
  );
};
