import { useEffect, useState } from "react";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";
import type { FcboardElement } from "@fcboard/element/types";

type OverlayComponent =
  typeof import("./FunctionGraphInteraction").FunctionGraphInteraction;

const isGraph = (element: FcboardElement) =>
  element.type === "image" &&
  !element.isDeleted &&
  element.customData?.fcPlot?.renderer === "canvas" &&
  element.customData.fcPlot.layer !== "board";

export const BoardFunctionGraphs = ({ api }: { api: FcboardImperativeAPI }) => {
  const [Overlay, setOverlay] = useState<OverlayComponent | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    // onSceneMutation provides the initial snapshot, then only versioned
    // edits. Never walk all the ordinary strokes on every onChange.
    const ids = new Set<string>();
    let active = true;
    let requested = false;
    const sync = (
      updated: readonly FcboardElement[],
      removed: readonly string[],
    ) => {
      let changed = false;
      for (const id of removed) {
        if (ids.delete(id)) {
          changed = true;
        }
      }
      for (const element of updated) {
        if (isGraph(element)) {
          ids.add(element.id);
          changed = true;
        } else if (ids.delete(element.id)) {
          changed = true;
        }
      }
      if (!changed) {
        return;
      }
      // Commit only an invalidation. Undo can replace the scene again before
      // React paints, so the overlay must read the current elements itself.
      if (ids.size) {
        setRevision((value) => value + 1);
      } else {
        setRevision(0);
      }
      // Don't suspend the first graph after its PNG is already available.
      if (ids.size && !requested) {
        requested = true;
        void import("./FunctionGraphInteraction")
          .then(({ FunctionGraphInteraction }) => {
            if (active) {
              setOverlay(() => FunctionGraphInteraction);
            }
          })
          .catch((error) => {
            requested = false;
            console.error("[graph-overlay]", error);
          });
      }
    };
    const stop = api.onSceneMutation?.(sync);
    if (!stop) {
      sync(api.getSceneElements(), []);
    }
    return () => {
      active = false;
      stop?.();
    };
  }, [api]);
  return Overlay && revision ? (
    <Overlay api={api} tracked={!!api.onSceneMutation} />
  ) : null;
};
