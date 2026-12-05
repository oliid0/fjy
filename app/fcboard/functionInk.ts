import type { InkInput } from "./digitalInk";

const inkBounds = (input: InkInput) =>
  input.map((points) =>
    points.reduce(
      (box, [x, y]) => ({
        left: Math.min(box.left, x),
        right: Math.max(box.right, x),
        top: Math.min(box.top, y),
        bottom: Math.max(box.bottom, y),
      }),
      { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity },
    ),
  );

/** Failed ink on an earlier row must not poison the next independent function. */
export const latestFunctionInk = (
  input: InkInput,
  {
    rowGap = 0.35,
    minimumGap = 8,
    horizontalGapScale = 6,
    minimumHorizontalGap = 60,
    useGroupHeight = false,
  } = {},
) => {
  const bounds = inkBounds(input);
  const latest = bounds.at(-1);
  if (!latest) {
    return new Set<number>();
  }
  const latestHeight = latest.bottom - latest.top;
  let top = latest.top;
  let bottom = latest.bottom;
  let left = latest.left;
  let right = latest.right;
  const included = new Set<number>([bounds.length - 1]);
  // Connect superscripts without letting their combined height pull a
  // separate function row into the request.
  for (let pass = 0; pass < bounds.length; pass++) {
    let changed = false;
    for (let index = 0; index < bounds.length; index++) {
      const box = bounds[index];
      if (included.has(index)) {
        continue;
      }
      const gap = Math.max(
        minimumGap,
        Math.max(
          useGroupHeight ? bottom - top : latestHeight,
          box.bottom - box.top,
        ) * rowGap,
      );
      const horizontalGap = Math.max(
        minimumHorizontalGap,
        gap * horizontalGapScale,
      );
      if (
        box.top <= bottom + gap &&
        box.bottom >= top - gap &&
        box.left <= right + horizontalGap &&
        box.right >= left - horizontalGap
      ) {
        included.add(index);
        top = Math.min(top, box.top);
        bottom = Math.max(bottom, box.bottom);
        left = Math.min(left, box.left);
        right = Math.max(right, box.right);
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }
  return included;
};

const mathNeighbors = (input: InkInput, column: boolean) => {
  const bounds = inkBounds(input);
  const heights = bounds
    .map((box) => box.bottom - box.top)
    .filter((height) => height > 4)
    .sort((a, b) => a - b);
  const height = heights[Math.floor(heights.length / 2)] ?? 0;
  const horizontalGap = Math.max(12, height * 0.5);
  const arithmeticGlyphGap = Math.max(horizontalGap, height * 0.8);
  const rowGap = Math.max(8, height * (column ? 0.9 : 0.35));
  const adjacent = (a: typeof bounds[number], b: typeof bounds[number]) => {
    const widthA = a.right - a.left;
    const widthB = b.right - b.left;
    const glyphSpacing =
      column &&
      Math.min(widthA, widthB) <= height * 0.4 &&
      Math.max(widthA, widthB) <= height;
    const gap = glyphSpacing ? arithmeticGlyphGap : horizontalGap;
    return (
      a.left <= b.right + gap &&
      a.right >= b.left - gap &&
      a.top <= b.bottom + rowGap &&
      a.bottom >= b.top - rowGap
    );
  };
  return { bounds, adjacent };
};

/** Follow actual neighboring marks, at the scale of the handwriting. */
export const latestMathInk = (input: InkInput, column: boolean) => {
  const { bounds, adjacent } = mathNeighbors(input, column);
  const included = new Set<number>();
  if (!bounds.length) {
    return included;
  }
  included.add(bounds.length - 1);
  // Set iteration also visits newly connected strokes.
  for (const index of included) {
    bounds.forEach((box, candidate) => {
      if (!included.has(candidate) && adjacent(box, bounds[index])) {
        included.add(candidate);
      }
    });
  }
  return included;
};

export const mathInkTouches = (
  previous: InkInput,
  incoming: InkInput,
  column: boolean,
) => {
  const { bounds, adjacent } = mathNeighbors(
    [...previous, ...incoming],
    column,
  );
  const next = bounds.slice(previous.length);
  return bounds
    .slice(0, previous.length)
    .some((box) => next.some((other) => adjacent(box, other)));
};
