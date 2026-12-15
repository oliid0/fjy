import type { Spec } from "@fcboard/fcboard/visualizationRuntime";

import { functionView, plotSize } from "./plotModel";

import type { Plot, Geometry } from "./plotModel";

export { plotSize } from "./plotModel";
export const functionColors = ["#2563eb", "#f97316", "#eab308"] as const;
export type FunctionStroke = {
  width?: number;
  strokeStyle?: "solid" | "dashed" | "dotted";
  /** Scene size / canonical plot size, excluding viewport zoom and DPR. */
  scale?: number;
};
export const graphNumber = (number: number) =>
  String(Number(number.toPrecision(6)));

/** The numeric engine supplies real branches. Vega renders the data, axes and labels. */
export const curveSpec = (
  data: Geometry,
  plot: Plot,
  color: string = functionColors[0],
  size = plotSize,
  stroke: FunctionStroke = {},
): Spec => {
  const { left, right, bottom, top } = functionView(plot);
  const { curves, intersections } = data;
  const width = size.width - 60;
  const height = size.height - 40;
  const chartColor = "#64748b";
  const scale = stroke.scale && stroke.scale > 0 ? stroke.scale : 1;
  const thickness = Math.max(0.5, stroke.width ?? 2);
  const dash =
    stroke.strokeStyle === "dashed"
      ? [8 / scale, (8 + thickness) / scale]
      : stroke.strokeStyle === "dotted"
      ? [1.5 / scale, (6 + thickness) / scale]
      : [];
  const seriesColor = (series: number) =>
    series ? functionColors[series] : color;
  return {
    width,
    height,
    padding: { left: 40, right: 20, top: 20, bottom: 20 },
    autosize: "none",
    data: [
      {
        name: "curves",
        values: curves.flatMap(({ lines }, series) =>
          lines.flatMap((line, branch) =>
            line.map(([x, y]) => ({
              x,
              y,
              series,
              branch,
              color: seriesColor(series),
            })),
          ),
        ),
      },
      {
        name: "intersections",
        values: intersections.map((point) => ({
          ...point,
          caption: `${point.label} (${graphNumber(point.x)}, ${graphNumber(
            point.y,
          )})`,
        })),
      },
      {
        name: "labels",
        values: curves.flatMap(({ expression, lines }, series) => {
          const last = lines.at(-1)?.at(-1);
          return last
            ? [
                {
                  x: last[0],
                  y: last[1],
                  label: `y = ${expression}`,
                  color: seriesColor(series),
                },
              ]
            : [];
        }),
      },
    ],
    signals: [
      { name: "xDomain", value: [left, right] },
      { name: "yDomain", value: [bottom, top] },
    ],
    scales: [
      {
        name: "x",
        type: "linear",
        range: "width",
        domain: { signal: "xDomain" },
        zero: false,
      },
      {
        name: "y",
        type: "linear",
        range: "height",
        domain: { signal: "yDomain" },
        zero: false,
      },
    ],
    axes: [
      {
        scale: "x",
        orient: "bottom",
        grid: true,
        domain: false,
        ticks: false,
        labels: false,
        gridOpacity: 0.18,
        tickCount: 5,
      },
      {
        scale: "y",
        orient: "left",
        grid: true,
        domain: false,
        ticks: false,
        labels: false,
        gridOpacity: 0.18,
        tickCount: 5,
      },
      {
        scale: "x",
        orient: "bottom",
        offset: { signal: "clamp(scale('y',0),0,height)-height" },
        labelColor: chartColor,
        tickCount: 5,
        domainColor: chartColor,
        tickColor: chartColor,
      },
      {
        scale: "y",
        orient: "left",
        offset: { signal: "-clamp(scale('x',0),0,width)" },
        labelColor: chartColor,
        tickCount: 5,
        domainColor: chartColor,
        tickColor: chartColor,
      },
    ],
    marks: [
      ...(
        plot.vegaMarks ?? [
          {
            type: "group" as const,
            from: {
              facet: {
                name: "curve",
                data: "curves",
                groupby: ["series", "branch"],
              },
            },
            encode: {
              update: { width: { value: width }, height: { value: height } },
            },
            marks: [
              {
                type: "line" as const,
                from: { data: "curve" },
                clip: true,
                encode: {
                  update: {
                    x: { scale: "x", field: "x" },
                    y: { scale: "y", field: "y" },
                    stroke: { field: "color" },
                    strokeWidth: { value: thickness / scale },
                    strokeDash: { value: dash },
                    strokeCap: { value: "round" as const },
                    strokeJoin: { value: "round" as const },
                  },
                },
              },
            ],
          },
        ]
      ).map((group) => {
        if (group.type !== "group") {
          throw new Error("Invalid curve group");
        }
        return {
          ...group,
          encode: {
            update: { width: { value: width }, height: { value: height } },
          },
          marks: group.marks?.map((line) => ({
            ...line,
            clip: true,
            encode: {
              update: {
                ...line.encode?.update,
                strokeWidth: { value: thickness / scale },
                strokeDash: { value: dash },
                strokeCap: { value: "round" as const },
                strokeJoin: { value: "round" as const },
              },
            },
          })) as typeof group.marks,
        };
      }),
      {
        type: "text",
        encode: {
          update: {
            text: { value: "x" },
            x: { signal: "width+5" },
            y: { signal: "clamp(scale('y',0),0,height)-5" },
            fill: { value: chartColor },
          },
        },
      },
      {
        type: "text",
        encode: {
          update: {
            text: { value: "y" },
            x: { signal: "clamp(scale('x',0),0,width)-6" },
            y: { value: -6 },
            fill: { value: chartColor },
          },
        },
      },
      {
        type: "text",
        from: { data: "intersections" },
        encode: {
          update: {
            text: { field: "caption" },
            x: { scale: "x", field: "x", offset: 5 },
            y: { scale: "y", field: "y", offset: -6 },
            fill: { value: chartColor },
          },
        },
      },
      {
        type: "symbol",
        from: { data: "intersections" },
        encode: {
          update: {
            x: { scale: "x", field: "x" },
            y: { scale: "y", field: "y" },
            fill: { value: chartColor },
            size: { value: 40 },
          },
        },
      },
      {
        type: "text",
        from: { data: "labels" },
        clip: true,
        encode: {
          update: {
            x: { scale: "x", field: "x", offset: -4 },
            y: { signal: "clamp(scale('y', datum.y)-8, 12, height-4)" },
            align: { value: "right" },
            fill: { field: "color" },
            text: { field: "label" },
          },
        },
      },
    ],
  };
};
