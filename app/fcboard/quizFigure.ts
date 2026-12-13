import { validateVisualization } from "@fcboard/fcboard/visualizationValidation";

import type { InteractiveResource } from "@fcboard/fcboard/interactiveHtml";
import type { Visualization } from "@fcboard/fcboard/visualizationRuntime";

export type QuizFigure =
  | Visualization
  | {
      mode: "jsxgraph";
      boundingbox: [number, number, number, number];
      axis?: boolean;
      elements: {
        id: string;
        type: string;
        parents: unknown[];
        attributes?: Record<string, unknown>;
      }[];
    };

const jsGraphSpec = (input: unknown) => {
  const value = input as {
    options?: { title?: string };
    axes?: { bottom?: { label?: string }[]; left?: { label?: string }[] };
    series?: {
      name?: string;
      type?: string;
      data?: { x?: number[]; y?: number[] };
    }[];
  } | null;
  if (
    !Array.isArray(value?.series) ||
    !value.series.length ||
    value.series.length > 12
  ) {
    throw new Error("Invalid jsGraph series");
  }
  return validateVisualization({
    mode: "vega-lite",
    spec: {
      width: 450,
      height: 300,
      title:
        typeof value.options?.title === "string" ? value.options.title : "",
      layer: value.series.map((series) => {
        const { x, y } = series?.data || {};
        if (
          !Array.isArray(x) ||
          !Array.isArray(y) ||
          x.length !== y.length ||
          !x.length ||
          x.length > 1000 ||
          !x.every(Number.isFinite) ||
          !y.every(Number.isFinite) ||
          !["line", "scatter"].includes(series.type || "")
        ) {
          throw new Error("Invalid jsGraph coordinates");
        }
        return {
          data: {
            values: x.map((coordinate, index) => ({
              x: coordinate,
              y: y[index],
            })),
          },
          mark: series.type === "scatter" ? "point" : "line",
          encoding: {
            x: {
              field: "x",
              type: "quantitative",
              title: value.axes?.bottom?.[0]?.label || "x",
            },
            y: {
              field: "y",
              type: "quantitative",
              title: value.axes?.left?.[0]?.label || "y",
            },
            ...(series.type === "line" && {
              order: { field: "x", type: "quantitative" },
            }),
          },
        };
      }),
    },
  });
};

/** The app renders validated declarative data with the installed graphics engines. */
export const validateQuizFigure = (input: unknown): QuizFigure => {
  const figure = input as
    | (Record<string, unknown> & { spec?: Record<string, unknown> })
    | null;
  if (figure?.mode === "jsgraph" || Array.isArray(figure?.series)) {
    return jsGraphSpec(figure.spec || figure);
  }
  const spec = figure?.spec || figure;
  if (
    typeof spec?.$schema === "string" &&
    /vega.github.io\/schema\/vega(?:-lite)?\//.test(spec.$schema)
  ) {
    return validateVisualization({
      mode: spec.$schema.includes("/vega-lite/") ? "vega-lite" : "vega",
      spec,
    });
  }
  const value = input as QuizFigure;
  if (value?.mode === "vega" || value?.mode === "vega-lite") {
    return validateVisualization(value);
  }
  if (
    value?.mode !== "jsxgraph" ||
    !Array.isArray(value.boundingbox) ||
    value.boundingbox.length !== 4 ||
    !value.boundingbox.every(Number.isFinite) ||
    value.boundingbox[0] >= value.boundingbox[2] ||
    value.boundingbox[1] <= value.boundingbox[3] ||
    !Array.isArray(value.elements) ||
    !value.elements.length ||
    value.elements.length > 200
  ) {
    throw new Error("Invalid quiz diagram JSON");
  }
  const ids = new Set<string>();
  for (const element of value.elements) {
    if (
      !element ||
      typeof element.id !== "string" ||
      !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(element.id) ||
      ids.has(element.id) ||
      ![
        "point",
        "line",
        "segment",
        "arrow",
        "polygon",
        "circle",
        "angle",
        "curve",
        "text",
      ].includes(element.type) ||
      !Array.isArray(element.parents)
    ) {
      throw new Error("Invalid quiz diagram element");
    }
    ids.add(element.id);
  }
  const json = JSON.stringify(value);
  if (
    json.length > 100000 ||
    /"(?:__proto__|prototype|constructor|url|href)"\s*:/.test(json)
  ) {
    throw new Error("Invalid quiz diagram data");
  }
  return value;
};

export const quizFigureResource = async (
  input: unknown,
  title: string,
): Promise<InteractiveResource> => {
  const value = validateQuizFigure(input);
  title = title.slice(0, 160);
  if (value.mode === "vega" || value.mode === "vega-lite") {
    const { visualizationSvg } = await import(
      "@fcboard/fcboard/visualizationRuntime"
    );
    const svg = await visualizationSvg(value);
    return {
      id: crypto.randomUUID(),
      title,
      html: `<!doctype html><html><head><style>body{margin:8px;background:white}svg{display:block;max-width:100%;height:auto}</style></head><body>${svg}</body></html>`,
    };
  }
  const json = JSON.stringify(value);
  const html =
    '<!doctype html><html><head><style>html,body,#figure{margin:0;width:100%;height:100%;overflow:hidden;background:white}</style></head><body><main id="figure" data-fc-graphics></main>';
  const payload = json.replace(/</g, "\\u003c");
  return {
    id: crypto.randomUUID(),
    title,
    libraries: ["jsxgraph"],
    html: `${html}<script>
    const figure=${payload};
    const board=JXG.JSXGraph.initBoard('figure',{boundingbox:figure.boundingbox,axis:!!figure.axis,renderer:'svg',showCopyright:false,showNavigation:false,keepaspectratio:true});
    board.suspendUpdate();
    for(const element of figure.elements) board.create(element.type,element.parents,Object.assign({},element.attributes,{id:element.id,fixed:true,highlight:false}));
    board.unsuspendUpdate();
    document.dispatchEvent(new Event("fc-figure-ready"));
  </script></body></html>`,
  };
};
