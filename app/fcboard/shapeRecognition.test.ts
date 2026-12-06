import {
  fitInkShape,
  latestShapeInk,
  recognizeAngleMark,
  recognizedShapeSkeleton,
} from "./shapeRecognition";
import { factoryFlatShape } from "./factoryShapeGeometry";
import { recognizeInkContent } from "./inkRecognition";
import { defaults, saveSettings } from "./settings";
import * as digitalInk from "./digitalInk";

import type { InkInput, InkPoint } from "./digitalInk";

const dense = (points: InkPoint[]): InkInput => [
  points
    .slice(1)
    .flatMap((point, i) =>
      Array.from(
        { length: 12 },
        (_, j): InkPoint => [
          points[i][0] + ((point[0] - points[i][0]) * j) / 12,
          points[i][1] + ((point[1] - points[i][1]) * j) / 12,
        ],
      ),
    )
    .concat([points.at(-1)!]),
];
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});
it("preserves the four hand-drawn corners of an irregular closed polygon", async () => {
  saveSettings({ ...defaults, apiKey: "" }, false);
  vi.spyOn(digitalInk, "hasDigitalInk").mockReturnValue(true);
  const classify = vi
    .spyOn(digitalInk, "recognizeNativeInk")
    .mockResolvedValue({ candidates: ["ARROW", "RECTANGLE"], engine: "mlkit" });
  const strokes = dense([
    [0, 0],
    [100, 20],
    [40, 100],
    [30, 30],
    [0, 0],
  ]);
  const polygon = fitInkShape(strokes);
  expect(polygon?.points).toEqual([
    [0, 0],
    [100, 20],
    [40, 100],
    [30, 30],
    [0, 0],
  ]);
  const capture = vi.fn();
  await expect(
    recognizeInkContent(
      "shape",
      capture,
      strokes,
      new AbortController().signal,
    ),
  ).resolves.toMatchObject(polygon!);
  expect(classify).not.toHaveBeenCalled();
  expect(capture).not.toHaveBeenCalled();
  expect(() =>
    recognizedShapeSkeleton({ kind: "shape", shape: "arrow" }, strokes),
  ).toThrow("Shape endpoints");
});
it("recognizes a sampled circle locally with no API key or screenshot", async () => {
  saveSettings({ ...defaults, apiKey: "" }, false);
  const capture = vi.fn();
  const circle: InkInput = [
    Array.from({ length: 101 }, (_, i) => [
      200 + Math.cos((i * Math.PI) / 50) * 90,
      200 + Math.sin((i * Math.PI) / 50) * 90,
    ]),
  ];
  expect(
    await recognizeInkContent(
      "shape",
      capture,
      circle,
      new AbortController().signal,
    ),
  ).toMatchObject({ shape: "ellipse" });
  expect(capture).not.toHaveBeenCalled();
});
it.each(["star", "triangle", "pentagon", "hexagon"] as const)(
  "fits the APK %s geometry and preserves vertices",
  (kind) => {
    const shape = factoryFlatShape(kind, [50, 50], [250, 250], {
      color: "#000",
      width: 2,
      opacity: 100,
      fill: false,
    })[0];
    if (!("points" in shape) || !shape.points) {
      throw new Error("Expected polygon");
    }
    const points = shape.points.map(
      ([x, y]): InkPoint => [x + (shape.x || 0), y + (shape.y || 0)],
    );
    const result = fitInkShape(dense(points));
    expect(result?.shape).toBe(kind);
    expect(recognizedShapeSkeleton(result!, dense(points)).type).toBe("line");
  },
);
it("fits a rectangle from unordered edges and keeps its partial outline as lines", () => {
  const strokes: InkInput = [
    [
      [100, 100],
      [300, 100],
    ],
    [
      [100, 200],
      [300, 200],
    ],
    [
      [300, 200],
      [300, 100],
    ],
    [
      [100, 200],
      [100, 100],
    ],
  ];
  expect(fitInkShape(strokes)?.shape).toBe("rectangle");
  expect(fitInkShape(strokes.slice(0, 2))?.edges).toEqual(strokes.slice(0, 2));
  expect(
    latestShapeInk([
      [
        [900, 900],
        [1100, 1000],
      ],
      ...strokes,
    ]),
  ).toEqual(new Set([4, 1, 2, 3]));
});
it("fits a tilted hand-drawn square at its full size", () => {
  const angle = (17 * Math.PI) / 180;
  const points: InkPoint[] = [
    [-100, -100],
    [100, -100],
    [100, 100],
    [-100, 100],
    [-100, -100],
  ].map(([x, y]) => [
    300 + x * Math.cos(angle) - y * Math.sin(angle),
    300 + x * Math.sin(angle) + y * Math.cos(angle),
  ]);
  const result = fitInkShape(dense(points));
  expect(result?.shape).toBe("rectangle");
  const shape = recognizedShapeSkeleton(result!, dense(points));
  expect(shape.type).toBe("line");
  expect(
    "points" in shape &&
      Math.max(...shape.points!.map((point) => point[0])) -
        Math.min(...shape.points!.map((point) => point[0])),
  ).toBeGreaterThan(200);
});
it("measures a drawn corner arc as 90 degrees and ignores a mark elsewhere", () => {
  const polygon: InkPoint[] = [
    [100, 100],
    [300, 100],
    [100, 300],
    [100, 100],
  ];
  const arc: InkInput = [
    Array.from({ length: 20 }, (_, i) => [
      100 + 20 * Math.cos((i * Math.PI) / 38),
      100 + 20 * Math.sin((i * Math.PI) / 38),
    ]),
  ];
  const result = recognizeAngleMark(arc, [{ id: "triangle", points: polygon }]);
  expect(result?.target).toBe("triangle");
  expect(result?.shapes[1]).toMatchObject({ type: "text", text: "90°" });
  expect(
    recognizeAngleMark(
      [arc[0].map(([x, y]) => [x + 500, y + 500])],
      [{ id: "triangle", points: polygon }],
    ),
  ).toBeUndefined();
});

it("converts open hand-drawn edges locally without waiting for a closed template", async () => {
  saveSettings({ ...defaults, apiKey: "test" }, false);
  const capture = vi.fn();
  await expect(
    recognizeInkContent(
      "shape",
      capture,
      [
        [
          [0, 0],
          [100, 0],
        ],
        [
          [100, 0],
          [50, 100],
        ],
      ],
      new AbortController().signal,
    ),
  ).resolves.toEqual({
    kind: "shape",
    shape: "line",
    edges: [
      [
        [0, 0],
        [100, 0],
      ],
      [
        [100, 0],
        [50, 100],
      ],
    ],
  });
  expect(capture).not.toHaveBeenCalled();
});

it("keeps a concave vertex's reflex interior angle instead of reporting its exterior", () => {
  const points: InkPoint[] = [
    [0, 0],
    [100, 0],
    [100, 40],
    [40, 40],
    [40, 100],
    [0, 100],
    [0, 0],
  ];
  const arc: InkInput = [
    Array.from({ length: 40 }, (_, i) => [
      40 + 10 * Math.cos((-i * Math.PI) / 26),
      40 + 10 * Math.sin((-i * Math.PI) / 26),
    ]),
  ];
  expect(
    recognizeAngleMark(arc, [{ id: "concave", points }])?.shapes[1],
  ).toMatchObject({ type: "text", text: "270°" });
});

it("preserves every drawn edge of a wireframe cube", () => {
  const front: InkPoint[] = [
    [0, 0],
    [80, 0],
    [80, 80],
    [0, 80],
  ];
  const back: InkPoint[] = front.map(([x, y]) => [x + 32, y + 24]);
  const edges: InkInput = [
    ...front.map((p, i) => [p, front[(i + 1) % 4]]),
    ...back.map((p, i) => [p, back[(i + 1) % 4]]),
    ...front.map((p, i) => [p, back[i]]),
  ];
  const wobbly = edges.map(([start, end]): InkPoint[] =>
    Array.from({ length: 13 }, (_, i) => {
      const t = i / 12;
      const jitter = Math.sin((i * Math.PI) / 3) * (i === 12 ? 0 : 1.6);
      return [
        start[0] + (end[0] - start[0]) * t + jitter,
        start[1] + (end[1] - start[1]) * t - jitter,
      ];
    }),
  );
  expect(fitInkShape(wobbly)?.edges).toEqual(edges);
});

it("can straighten several corners drawn with one pen stroke while retaining a broad curve", () => {
  expect(
    fitInkShape([
      [
        [0, 80],
        [0, 45],
        [1, 0],
        [40, 2],
        [80, 0],
      ],
    ])?.edges,
  ).toEqual([
    [
      [0, 80],
      [1, 0],
    ],
    [
      [1, 0],
      [80, 0],
    ],
  ]);
  const curve: InkPoint[] = Array.from({ length: 25 }, (_, i) => {
    const angle = (i * Math.PI) / 24;
    return [Math.cos(angle) * 40, Math.sin(angle) * 40];
  });
  expect(fitInkShape([curve])).toBeUndefined();
});

it("straightens the valid edges of a group without replacing a nearby curve", async () => {
  const curved: InkPoint[] = Array.from({ length: 25 }, (_, i) => {
    const angle = (i * Math.PI) / 24;
    return [40 + Math.cos(angle) * 40, Math.sin(angle) * 40];
  });
  const line: InkPoint[] = [
    [0, 0],
    [40, 2],
    [80, 0],
  ];
  const diagonal: InkPoint[] = [
    [80, 0],
    [88, 15],
    [100, 30],
  ];
  await expect(
    recognizeInkContent(
      "shape",
      vi.fn(),
      [line, curved, diagonal],
      new AbortController().signal,
    ),
  ).resolves.toMatchObject({
    shape: "line",
    sourceIndices: [0, 2],
    edges: [
      [line[0], line[2]],
      [diagonal[0], diagonal[2]],
    ],
  });
});

it("marks an angle from a short straight stroke crossing a triangle corner", () => {
  const triangle: { id: string; points: [number, number][] } = {
    id: "triangle",
    points: [
      [0, 0],
      [180, 0],
      [0, 140],
      [0, 0],
    ],
  };
  const mark = recognizeAngleMark(
    [
      [
        [27, 4],
        [5, 25],
      ],
    ],
    [triangle],
  );
  expect(mark?.target).toBe("triangle");
  expect(mark?.shapes).toContainEqual(expect.objectContaining({ text: "90°" }));
  expect(
    recognizeAngleMark(
      [
        [
          [27, 4],
          [30, 8],
        ],
      ],
      [triangle],
    ),
  ).toBeUndefined();
});

it("recognizes the captured circle with an overshot closing stroke", () => {
  const strokes: InkInput = [
    [
      [145.5, 167.5],
      [131.5, 175],
      [120, 184.5],
      [116, 195],
      [116, 205.5],
      [119, 223.5],
      [122, 232.5],
      [131, 245.5],
      [139, 252.5],
      [144, 254.5],
      [150, 255],
      [157, 253.5],
      [170.5, 243.5],
      [181, 228.5],
      [186.5, 214.5],
      [186.5, 202],
      [185.5, 197.5],
      [179, 190.5],
      [168.5, 183],
      [156.5, 178],
      [145.5, 178],
      [135, 180.5],
      [122, 187],
      [123.5, 190.5],
    ],
  ];
  expect(fitInkShape(strokes)?.shape).toBe("ellipse");
});

it("recognizes the captured star with an overshot closing stroke", () => {
  const strokes: InkInput = [
    [
      [208.5, 268.5],
      [228.5, 236],
      [273.5, 169],
      [273, 189.5],
      [265, 258.5],
      [263, 258],
      [258.5, 254],
      [246.5, 238],
      [236, 216.5],
      [230.5, 209],
      [231, 208],
      [263.5, 217],
      [294, 226.5],
      [243.5, 244.5],
      [195, 266],
      [191.5, 269.5],
    ],
  ];
  expect(fitInkShape(strokes)?.shape).toBe("star");
});
