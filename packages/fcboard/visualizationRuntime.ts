// Run before dependencies that may capture structuredClone at module scope.
// eslint-disable-next-line import/order
import "./vendor/vega/compatibility.js";

import * as runtime from "vega";
import { expressionInterpreter } from "vega-interpreter";

import { validateVisualization } from "./visualizationValidation";

import type { Loader, Spec, View } from "vega";
import type { Result, VisualizationSpec } from "vega-embed";

export { validateVisualization };

export type Visualization = {
  mode: "vega" | "vega-lite";
  spec: Record<string, unknown>;
};
export type VisualizationView = View;
export type { Spec };

// SVGStringRenderer is exported by Vega 6.4.0 but missing from vega-typings.
// Its four methods follow the installed vega-scenegraph source exactly.
export const vega = runtime as typeof runtime & {
  CanvasRenderer: new () => {
    initialize(
      target: null,
      width: number,
      height: number,
      origin: number[],
      scale: number,
      options: { externalContext: CanvasRenderingContext2D },
    ): { render(root: unknown): void };
  };
  SVGStringRenderer: new (loader?: Loader) => {
    initialize: (
      target: null,
      width: number,
      height: number,
      origin: [number, number],
    ) => {
      render: (root: unknown) => { svg: () => string | null };
    };
  };
};

export const createInlineVegaView = (spec: Spec) =>
  new runtime.View(runtime.parse(spec, undefined, { ast: true }), {
    renderer: "none",
    loader: inlineVisualizationLoader(),
    expr: expressionInterpreter,
  });

export const inlineVisualizationLoader = (): Loader => {
  const reject = () =>
    Promise.reject(new Error("External visualization data is disabled"));
  return {
    load: reject,
    http: reject,
    file: reject,
    sanitize: (uri) =>
      /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(uri)
        ? Promise.resolve({ href: uri })
        : Promise.reject(
            new Error("External visualization assets are disabled"),
          ),
  };
};

export const createVisualizationView = async (
  target: HTMLElement,
  value: Visualization,
) => {
  const visualization = validateVisualization(value);
  const { default: embed } = await import("vega-embed");
  return embed(target, visualization.spec as VisualizationSpec, {
    mode: visualization.mode,
    renderer: "svg",
    actions: false,
    defaultStyle: false,
    tooltip: false,
    ast: true,
    loader: inlineVisualizationLoader(),
  });
};

export const visualizationSvg = async (value: Visualization) => {
  const target = document.createElement("div");
  let result: Result | undefined;
  try {
    result = await createVisualizationView(target, value);
    const svg = await result.view.toSVG();
    const document = new DOMParser().parseFromString(svg, "image/svg+xml");
    if (
      !document.querySelector(
        ".role-mark path[d], .role-mark rect, .role-mark circle, .role-mark line, .role-mark text",
      )
    ) {
      throw new Error("The visualization rendered no data marks");
    }
    return svg;
  } finally {
    result?.finalize();
    target.replaceChildren();
  }
};
