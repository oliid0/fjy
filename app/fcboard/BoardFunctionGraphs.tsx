import { lazy, Suspense, useEffect, useState } from "react";

import type { FcboardImperativeAPI } from "@fcboard/fcboard/types";
import type { FcboardElement } from "@fcboard/element/types";

const FunctionGraphInteraction = lazy(() =>
  import("./FunctionGraphInteraction").then(({ FunctionGraphInteraction }) => ({
    default: FunctionGraphInteraction,
  })),
);

const isGraph = (element: FcboardElement) =>
  element.type === "image" &&
  !element.isDeleted &&
  element.customData?.fcPlot?.renderer === "canvas" &&
  element.customData.fcPlot.layer !== "board";

export const BoardFunctionGraphs = ({ api }: { api: FcboardImperativeAPI }) => {
  const [hasGraphs, setHasGraphs] = useState(() =>
    api.getSceneElements().some(isGraph),
  );
  useEffect(() => {
    const ids = new Set(
      api
        .getSceneElements()
        .filter(isGraph)
        .map(({ id }) => id),
    );
    setHasGraphs(ids.size > 0);
    return api.onSceneMutation?.((updated, removed) => {
      const before = ids.size > 0;
      for (const id of removed) {
        ids.delete(id);
      }
      for (const element of updated) {
        if (isGraph(element)) {
          ids.add(element.id);
        } else {
          ids.delete(element.id);
        }
      }
      const hasAny = ids.size > 0;
      if (before !== hasAny) {
        setHasGraphs(hasAny);
      }
    });
  }, [api]);
  return hasGraphs ? (
    <Suspense fallback={null}>
      <FunctionGraphInteraction api={api} />
    </Suspense>
  ) : null;
};
