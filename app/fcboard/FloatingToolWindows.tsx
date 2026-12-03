import { useEffect, useSyncExternalStore } from "react";
import { InteractiveResourceFrame } from "@fcboard/fcboard/components/InteractiveResourceFrame";

import { classroomCommands } from "./commands";
import {
  closePageTools,
  closeToolWindow,
  focusToolWindow,
  toolWindows,
  updateToolWindow,
  watchWindows,
} from "./toolWindows";

export const ToolWindows = () => {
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
  return (
    <>
      {windows.map(({ id, bounds, resource }) => (
        <div
          key={id}
          className="fc-tool-window"
          onPointerDownCapture={() => focusToolWindow(id)}
          style={{
            position: "fixed",
            zIndex: 10,
            pointerEvents: "auto",
            left: bounds.x,
            top: bounds.y,
            width: bounds.width,
            height: bounds.height,
          }}
        >
          <InteractiveResourceFrame
            objectId={id}
            surface="whiteboard"
            resource={resource}
            onResourceChange={(resource) => updateToolWindow(id, { resource })}
            window={{
              bounds,
              viewport: {
                left: 0,
                top: 0,
                right: innerWidth,
                bottom: innerHeight,
              },
              onCommit: (bounds) => updateToolWindow(id, { bounds }),
              onClose: () => closeToolWindow(id),
            }}
          />
        </div>
      ))}
    </>
  );
};
