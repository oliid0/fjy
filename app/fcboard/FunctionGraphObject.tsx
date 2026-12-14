import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { InlineFunctionGraph } from "./InlineFunctionGraph";

import type { ComponentProps } from "react";
import type { FunctionGraphInput } from "./InlineFunctionGraph";

type Props = Omit<
  ComponentProps<typeof InlineFunctionGraph>,
  "inputRef" | "onIdle"
> & {
  selected: boolean;
  preview?: string;
  onSelect?: () => void;
  onReady?: () => void;
  onErasePointer?: (
    event: import("react").PointerEvent<HTMLDivElement>,
  ) => boolean;
};

/** Idle floating objects keep a real hit surface and their saved pixels. Only
 * selected objects or active contacts allocate a live rendering backing store. */
export const FunctionGraphObject = ({
  selected,
  preview,
  onSelect,
  onReady,
  onErasePointer,
  interactive = true,
  ...graph
}: Props) => {
  const [engaged, setEngaged] = useState(false);
  const input = useRef<FunctionGraphInput>(null);
  // A complex plot already has its worker-generated PNG. Only an interactive
  // canvas needs the general renderer in the UI process.
  const [renderer, setRenderer] = useState<Props["drawFunctionGraph"]>();
  const live = selected || engaged;
  const draw = graph.drawFunctionGraph ?? renderer;
  const { onError } = graph;
  useLayoutEffect(() => {
    if (!live || draw) {
      return;
    }
    let active = true;
    void import("./functionVisualization")
      .then(({ drawFunctionGraph }) => {
        if (active) {
          setRenderer(() => drawFunctionGraph);
        }
      })
      .catch((error) => {
        if (active) {
          onError(String(error));
        }
      });
    return () => {
      active = false;
    };
  }, [live, draw, onError]);
  useLayoutEffect(() => {
    onReady?.();
    return () => onReady?.();
  }, [onReady]);
  return (
    <div
      id={`fc-inline-function-${graph.id}`}
      data-native-resource-object-id={graph.id}
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        pointerEvents: interactive ? "auto" : "none",
        touchAction: "none",
      }}
      onPointerDownCapture={(event) => {
        if (onErasePointer?.(event)) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onWheel={(event) => event.stopPropagation()}
      onPointerDown={(event) => {
        if (
          !interactive ||
          event.button !== 0 ||
          event.target instanceof HTMLCanvasElement
        ) {
          return;
        }
        flushSync(() => {
          onSelect?.();
          setEngaged(true);
        });
        if (input.current?.down(event.nativeEvent, graph.allowRange)) {
          event.stopPropagation();
        }
      }}
    >
      {live && (
        <InlineFunctionGraph
          {...graph}
          drawFunctionGraph={draw}
          interactive={interactive}
          inputRef={input}
          onIdle={() => setEngaged(false)}
        />
      )}
      {(!live || !draw) && (
        <img
          src={preview}
          alt={`y = ${graph.plot.expression}`}
          draggable={false}
          style={{
            ...(live ? ({ position: "absolute", inset: 0 } as const) : {}),
            width: "100%",
            height: "100%",
            display: "block",
            pointerEvents: "none",
          }}
        />
      )}
    </div>
  );
};
