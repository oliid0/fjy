import { InkRequests } from "./inkRequests";

import type { InkInput } from "./digitalInk";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
const ink = (x: number): InkInput => [
  [
    [x, 100],
    [x + 100, 160],
  ],
];
it.each(["function", "calculation"])(
  "keeps adjacent %s requests independent after recognition starts or fails",
  (mode) => {
    const requests = new InkRequests();
    const a = { id: "a", points: ink(100)[0] };
    const b = { id: "b", points: ink(240)[0] };
    const c = { id: "c", points: ink(380)[0] };
    const id = (item: typeof a) => item.id;
    const strokes = (items: readonly typeof a[]) =>
      items.map((item) => item.points);
    const first = new AbortController();
    requests.reserve(first, [a.id], [a.points], mode);
    requests.start(first);
    requests.revise([b.points], mode);
    expect(first.signal.aborted).toBe(false);
    expect(requests.source([a, b], mode, id, strokes)).toEqual([b]);
    const second = new AbortController();
    requests.reserve(second, [b.id], [b.points], mode);
    requests.start(second);
    requests.finish(first, true);
    requests.revise([c.points], mode);
    expect(requests.source([a, b, c], mode, id, strokes)).toEqual([c]);
    expect(first.signal.aborted).toBe(false);
    expect(second.signal.aborted).toBe(false);
    expect(requests.available(a.id)).toBe(false);
    expect(requests.busy).toBe(true);
    requests.finish(second, false);
    expect(requests.busy).toBe(false);
    // Modifying/removing an expression's actual source still invalidates it.
    requests.prune([b.id, c.id]);
    expect(first.signal.aborted).toBe(true);
  },
);
it.each(["function", "calculation"])(
  "retries an unfinished %s expression when a nearby symbol arrives after recognition",
  (mode) => {
    const requests = new InkRequests();
    const a = { id: "a", points: ink(100)[0] };
    const b = { id: "b", points: ink(209)[0] };
    const first = new AbortController();
    requests.reserve(first, [a.id], [a.points], mode);
    requests.start(first);
    requests.finish(first, true);
    expect(
      requests.source(
        [a, b],
        mode,
        (item) => item.id,
        (items) => items.map((item) => item.points),
      ),
    ).toEqual([a, b]);
    expect(first.signal.aborted).toBe(true);
  },
);
it.each(["function", "calculation"])(
  "still combines unfinished %s glyphs before recognition starts",
  (mode) => {
    const requests = new InkRequests();
    const first = new AbortController();
    requests.reserve(first, ["a"], ink(100), mode);
    requests.revise(ink(205), mode);
    expect(first.signal.aborted).toBe(true);
  },
);
it.each(["text", "language"])(
  "keeps detached %s strokes in one writing region and leaves a distant word independent",
  (mode) => {
    const requests = new InkRequests();
    const stem = {
      id: "stem",
      points: [
        [100, 140],
        [100, 180],
      ] as [number, number][],
    };
    const dot = { id: "dot", points: [[100, 120]] as [number, number][] };
    const distant = new AbortController();
    const first = new AbortController();
    requests.reserve(first, [stem.id], [stem.points], mode);
    requests.reserve(distant, ["distant"], ink(500), mode);
    requests.revise([dot.points], mode);
    expect(first.signal.aborted).toBe(true);
    expect(distant.signal.aborted).toBe(false);
    expect(
      requests.source(
        [stem, dot],
        mode,
        (item) => item.id,
        (items) => items.map((item) => item.points),
      ),
    ).toEqual([stem, dot]);
    const bars = [100, 140, 180].map((y, index) => ({
      id: String(index),
      points: [
        [100, y],
        [200, y],
      ] as [number, number][],
    }));
    expect(
      requests.source(
        bars,
        mode,
        (item) => item.id,
        (items) => items.map((item) => item.points),
      ),
    ).toEqual(bars);
  },
);
it("revises only a nearby contact while another pending region keeps its own deadline", () => {
  const requests = new InkRequests();
  const first = new AbortController();
  const second = new AbortController();
  const a = vi.fn();
  const b = vi.fn();
  requests.reserve(first, ["first"], ink(100), "magic");
  requests.schedule(first, a, 1600);
  vi.advanceTimersByTime(400);
  requests.reserve(second, ["second"], ink(500), "magic");
  requests.schedule(second, b, 1600);
  requests.revise(
    [
      [
        [180, 130],
        [220, 150],
      ],
    ],
    "magic",
  );
  expect(first.signal.aborted).toBe(true);
  expect(second.signal.aborted).toBe(false);
  vi.advanceTimersByTime(1599);
  expect(a).not.toHaveBeenCalled();
  expect(b).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(b).toHaveBeenCalledTimes(1);
});
it("deletes only removed regions and cancels all remaining timers on a page change", () => {
  const requests = new InkRequests();
  const first = new AbortController();
  const second = new AbortController();
  const a = vi.fn();
  const b = vi.fn();
  requests.reserve(first, ["first"], ink(100), "magic");
  requests.reserve(second, ["second"], ink(500), "magic");
  requests.schedule(first, a, 1600);
  requests.schedule(second, b, 1600);
  requests.prune(["second"]);
  expect(first.signal.aborted).toBe(true);
  expect(second.signal.aborted).toBe(false);
  requests.cancelAll();
  vi.advanceTimersByTime(2000);
  expect(a).not.toHaveBeenCalled();
  expect(b).not.toHaveBeenCalled();
  expect(second.signal.aborted).toBe(true);
});

it("releases relocated ink IDs for a new request while an independent region keeps its deadline", () => {
  const requests = new InkRequests();
  const moved = new AbortController();
  const other = new AbortController();
  const staleWork = vi.fn();
  const otherWork = vi.fn();
  let valid = true;
  requests.reserve(moved, ["moved"], ink(100), "text", () => valid);
  requests.reserve(other, ["other"], ink(500), "text");
  requests.schedule(moved, staleWork, 700);
  requests.schedule(other, otherWork, 700);
  vi.advanceTimersByTime(400);
  valid = false;
  requests.prune(["moved", "other"]);
  expect(moved.signal.aborted).toBe(true);
  expect(requests.available("moved")).toBe(true);
  expect(other.signal.aborted).toBe(false);
  vi.advanceTimersByTime(300);
  expect(staleWork).not.toHaveBeenCalled();
  expect(otherWork).toHaveBeenCalledTimes(1);
});

it.each(["text", "language"])(
  "keeps nearby words together but separates adjacent writers in %s",
  (mode) => {
    const requests = new InkRequests();
    const a = { id: "a", points: ink(100)[0] };
    const b = { id: "b", points: ink(240)[0] };
    const other = { id: "other", points: ink(650)[0] };
    const id = (item: typeof a) => item.id;
    const strokes = (items: readonly typeof a[]) =>
      items.map((item) => item.points);
    expect(requests.source([a, b], mode, id, strokes)).toEqual([a, b]);
    expect(requests.source([a, b, other], mode, id, strokes)).toEqual([other]);
  },
);

it.each(["function", "calculation"])(
  "starts adjacent %s expressions at their own deadlines even when both are written before inference",
  (mode) => {
    const requests = new InkRequests();
    const first = new AbortController();
    const second = new AbortController();
    const firstInk = ink(100);
    const secondInk = ink(240);
    const startFirst = vi.fn();
    const startSecond = vi.fn();
    requests.reserve(first, ["a"], firstInk, mode);
    requests.schedule(first, startFirst, 350);
    vi.advanceTimersByTime(200);
    requests.revise(secondInk, mode);
    expect(first.signal.aborted).toBe(false);
    requests.reserve(second, ["b"], secondInk, mode);
    requests.schedule(second, startSecond, 350);
    vi.advanceTimersByTime(150);
    expect(startFirst).toHaveBeenCalledTimes(1);
    expect(startSecond).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(startSecond).toHaveBeenCalledTimes(1);
  },
);

it("splits a batch of arithmetic at a completed equals sign even when the next sum is close", () => {
  const points: InkInput = [
    [
      [10, 10],
      [20, 50],
    ],
    [
      [30, 10],
      [40, 50],
    ],
    [
      [43, 24],
      [53, 24],
    ],
    [
      [43, 31],
      [53, 31],
    ],
    [
      [62, 10],
      [72, 50],
    ],
    [
      [80, 10],
      [90, 50],
    ],
  ];
  const strokes = points.map((stroke, id) => ({ id: String(id), stroke }));
  const requests = new InkRequests();
  expect(
    requests.source(
      strokes,
      "calculation",
      ({ id }) => id,
      (items) => items.map(({ stroke }) => stroke),
    ),
  ).toEqual(strokes.slice(4));
});

it("keeps a second function and its superscript separate from the previous row", () => {
  const points: InkInput = [
    [
      [100, 60],
      [115, 100],
    ],
    [
      [120, 60],
      [135, 100],
    ],
    [
      [100, 125],
      [115, 165],
    ],
    [
      [120, 125],
      [135, 165],
    ],
    [
      [137, 117],
      [148, 129],
    ],
  ];
  const strokes = points.map((stroke, id) => ({ id: String(id), stroke }));
  expect(
    new InkRequests().source(
      strokes,
      "function",
      ({ id }) => id,
      (items) => items.map(({ stroke }) => stroke),
    ),
  ).toEqual(strokes.slice(2));
});

it.each(["function", "calculation"])(
  "keeps spaced equations and both equals strokes in one %s request",
  (mode) => {
    const points: InkInput = [
      [
        [20, 40],
        [36, 80],
      ],
      [
        [66, 48],
        [94, 48],
      ],
      [
        [66, 61],
        [94, 61],
      ],
      [
        [125, 40],
        [147, 78],
      ],
      [
        [146, 40],
        [125, 78],
      ],
    ];
    const strokes = points.map((stroke, id) => ({ id: String(id), stroke }));
    const requests = new InkRequests();
    const left = new AbortController();
    const id = (item: typeof strokes[number]) => item.id;
    const ink = (items: readonly typeof strokes[number][]) =>
      items.map(({ stroke }) => stroke);
    requests.reserve(left, [strokes[0].id], ink(strokes.slice(0, 1)), mode);
    requests.start(left);
    requests.finish(left, true);
    expect(requests.source(strokes, mode, id, ink)).toEqual(strokes);
    expect(left.signal.aborted).toBe(true);
  },
);
