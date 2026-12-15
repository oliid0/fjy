import type { InkInput, InkPoint } from "./digitalInk";

const boxes = (input: InkInput) =>
  input.flatMap((stroke, index) => {
    if (!stroke.length) {
      return [];
    }
    const box = {
      index,
      left: Infinity,
      right: -Infinity,
      top: Infinity,
      bottom: -Infinity,
    };
    for (const [x, y] of stroke) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        return [];
      }
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
    }
    return [box];
  });
const height = (box: { top: number; bottom: number }) => box.bottom - box.top;
const width = (box: { left: number; right: number }) => box.right - box.left;

/** Geometry identifies an ending, never the operands or arithmetic operation. */
const columnRule = (stroke: InkPoint[], box: StrokeBox) => {
  const first = stroke[0];
  const last = stroke.at(-1)!;
  const dx = last[0] - first[0];
  const dy = last[1] - first[1];
  const span = width(box);
  return (
    Math.abs(dx) >= span * 0.85 &&
    Math.abs(dy) <= Math.abs(dx) * 0.36 &&
    stroke.every(
      ([x, y]) =>
        Math.abs((y - first[1]) * dx - (x - first[0]) * dy) <=
        Math.abs(dx) * Math.max(2, span * 0.045),
    )
  );
};
const calculationEnd = (bounds: ReturnType<typeof boxes>, input: InkInput) => {
  const letters = bounds.slice(0, -1).filter((box) => height(box) > 4);
  const typical =
    letters.map(height).sort((a, b) => a - b)[Math.floor(letters.length / 2)] ||
    0;
  const horizontal = (box: typeof bounds[number]) =>
    height(box) <= Math.max(3, width(box) * 0.24) &&
    width(box) >= typical * 0.2;
  const last = bounds.at(-1);
  const previous = bounds.at(-2);
  if (!last || !typical) {
    return;
  }
  const right = Math.max(...letters.map((box) => box.right));
  const operandRight = Math.max(
    ...letters.filter((box) => box !== previous).map((box) => box.right),
  );
  const alignedBars = () => {
    if (!previous) {
      return false;
    }
    if (horizontal(last) && horizontal(previous)) {
      return true;
    }
    const a = lineSlope(input[last.index]);
    const b = lineSlope(input[previous.index]);
    return (
      a !== undefined &&
      b !== undefined &&
      Math.abs(a) <= 0.48 &&
      Math.abs(b) <= 0.48 &&
      Math.abs(a - b) < 0.16 &&
      Math.min(width(last), width(previous)) >= typical * 0.2
    );
  };
  if (
    previous &&
    alignedBars() &&
    Number.isFinite(operandRight) &&
    last.left >= operandRight - typical * 0.2 &&
    previous.left >= operandRight - typical * 0.2 &&
    matchingEqualBars(last, previous, typical, true)
  ) {
    return "equals";
  }
  const left = Math.min(...letters.map((box) => box.left));
  const bottom = Math.max(...letters.map((box) => box.bottom));
  const rows: { bottom: number }[] = [];
  for (const box of [...letters].sort((a, b) => a.top - b.top)) {
    const row = rows.at(-1);
    if (row && box.top <= row.bottom + typical * 0.08) {
      row.bottom = Math.max(row.bottom, box.bottom);
    } else {
      rows.push({ bottom: box.bottom });
    }
  }
  if (
    rows.length >= 2 &&
    columnRule(input[last.index], last) &&
    width(last) >= Math.max(typical * 0.65, (right - left) * 0.52) &&
    last.left <= left + typical * 0.65 &&
    last.right >= right - typical * 0.42 &&
    (last.top + last.bottom) / 2 >= bottom - typical * 0.16 &&
    letters.every((box) => box.bottom <= last.bottom + typical * 0.08)
  ) {
    return "column";
  }
};

export const calculationInk = (input: InkInput) => {
  const bounds = boxes(input);
  const ending = calculationEnd(bounds, input);
  return {
    complete: ending !== undefined,
    strokes:
      ending === "column"
        ? input.filter((_, index) => index !== bounds.at(-1)!.index)
        : input,
  };
};

/** Start another calculation after a finished expression in the same ink batch. */
export const lastCalculationBoundary = (input: InkInput) => {
  const bounds = boxes(input);
  for (let index = bounds.length - 2; index >= 2; index--) {
    const box = bounds[index];
    if (
      width(box) > 0 &&
      columnRule(input[box.index], box) &&
      calculationEnd(bounds.slice(0, index + 1), input)
    ) {
      return box.index + 1;
    }
  }
  return 0;
};

/** A completed bottom bar separates operand rows from a fraction or exponent. */
export const columnInkRows = (input: InkInput): InkInput[] | undefined => {
  const ending = calculationInk(input);
  if (!ending.complete || ending.strokes === input) {
    return;
  }
  const bounds = boxes(ending.strokes);
  const letters = bounds
    .filter((box) => height(box) > 4)
    .sort((a, b) => a.top - b.top);
  const typical =
    letters.map(height).sort((a, b) => a - b)[Math.floor(letters.length / 2)] ||
    0;
  const rows: { top: number; bottom: number; indices: number[] }[] = [];
  for (const box of letters) {
    const row = rows.at(-1);
    if (row && box.top <= row.bottom + typical * 0.08) {
      row.bottom = Math.max(row.bottom, box.bottom);
      row.indices.push(box.index);
    } else {
      rows.push({ top: box.top, bottom: box.bottom, indices: [box.index] });
    }
  }
  if (rows.length < 2 || rows.length > 12) {
    return;
  }
  for (const box of bounds.filter((box) => height(box) <= 4)) {
    const center = (box.top + box.bottom) / 2;
    const row = [...rows].sort(
      (a, b) =>
        Math.abs(center - (a.top + a.bottom) / 2) -
        Math.abs(center - (b.top + b.bottom) / 2),
    )[0];
    row.indices.push(box.index);
  }
  return rows.map((row) =>
    row.indices.sort((a, b) => a - b).map((index) => ending.strokes[index]),
  );
};

const divisionSigns = (bounds: ReturnType<typeof boxes>, typical: number) => {
  if (!typical) {
    return [];
  }
  const used = new Set<number>();
  return bounds.flatMap((bar) => {
    if (
      used.has(bar.index) ||
      width(bar) < 8 ||
      height(bar) > Math.max(3, width(bar) * 0.15)
    ) {
      return [];
    }
    const centerX = (bar.left + bar.right) / 2;
    const centerY = (bar.top + bar.bottom) / 2;
    const dots = bounds.filter(
      (dot) =>
        dot !== bar &&
        !used.has(dot.index) &&
        width(dot) <= Math.max(4, typical * 0.26) &&
        height(dot) <= Math.max(4, typical * 0.25) &&
        Math.abs((dot.left + dot.right) / 2 - centerX) <=
          Math.max(3, width(bar) * 0.3) &&
        Math.abs((dot.top + dot.bottom) / 2 - centerY) <= typical * 0.65 + 3,
    );
    const above = dots.filter((dot) => dot.bottom < bar.top - 1);
    const below = dots.filter((dot) => dot.top > bar.bottom + 1);
    if (above.length !== 1 || below.length !== 1) {
      return [];
    }
    const [top] = above;
    const [bottom] = below;
    const first = centerY - (top.top + top.bottom) / 2;
    const second = (bottom.top + bottom.bottom) / 2 - centerY;
    if (Math.min(first, second) < Math.max(first, second) * 0.45) {
      return [];
    }
    [bar, top, bottom].forEach((box) => used.add(box.index));
    return [{ bar, top, bottom }];
  });
};

type StrokeBox = ReturnType<typeof boxes>[number];

const centerX = (box: StrokeBox) => (box.left + box.right) / 2;
const centerY = (box: StrokeBox) => (box.top + box.bottom) / 2;
const strokeSize = (bounds: StrokeBox[]) => {
  const heights = bounds
    .map(height)
    .filter((size) => size > 4)
    .sort((a, b) => a - b);
  return heights[Math.floor(heights.length * 0.6)] || 0;
};

type Operator = "+" | "-" | "*" | "/";
type WrittenOperator = { symbol: Operator; parts: StrokeBox[] };

const lineSlope = (stroke: InkInput[number]) => {
  const [x, y] = stroke[0];
  const [endX, endY] = stroke.at(-1)!;
  const dx = endX - x;
  const dy = endY - y;
  const length = Math.hypot(dx, dy);
  if (
    length < 4 ||
    stroke.some(
      ([px, py]) =>
        Math.abs(dx * (py - y) - dy * (px - x)) > length * length * 0.15,
    )
  ) {
    return;
  }
  return dx ? dy / dx : Infinity;
};

const flat = (box: StrokeBox) =>
  width(box) >= 4 && height(box) <= Math.max(2, width(box) * 0.24);

const vertical = (box: StrokeBox) =>
  height(box) > 4 && width(box) <= height(box) * 0.28;

const matchingEqualBars = (
  first: StrokeBox,
  second: StrokeBox,
  scale: number,
  terminal = false,
) => {
  const overlap =
    Math.min(first.right, second.right) - Math.max(first.left, second.left);
  const gap = Math.abs(centerY(first) - centerY(second));
  return (
    gap >=
      Math.max(2, scale * 0.08, height(first) * 0.65, height(second) * 0.65) &&
    gap <= scale * (terminal ? 0.72 : 0.58) &&
    overlap >= Math.min(width(first), width(second)) * 0.72 &&
    overlap >= Math.max(width(first), width(second)) * (terminal ? 0.3 : 0.38)
  );
};

/** Split a written relation only when there is a distinct definition and body. */
export const functionInkSides = (ink: InkInput) => {
  const bounds = boxes(ink);
  const scale = strokeSize(bounds.filter((box) => !flat(box)));
  if (!scale || bounds.length < 4 || bounds.length > 96) {
    return;
  }
  const bars = bounds
    .filter((box) => {
      const slope = lineSlope(ink[box.index]);
      return (
        width(box) >= scale * 0.1 &&
        width(box) <= scale * 1.4 &&
        slope !== undefined &&
        Math.abs(slope) <= 0.35
      );
    })
    .map((box) => ({ ...box, parts: [box] }));
  // A brief lift within a bar leaves two neighboring pen strokes.
  for (let index = 1; index < bars.length; index++) {
    const a = bars[index - 1];
    const b = bars[index];
    if (
      Math.abs(a.index - b.index) === 1 &&
      Math.abs(centerY(a) - centerY(b)) <= scale * 0.08 &&
      Math.min(a.right, b.right) >= Math.max(a.left, b.left) - scale * 0.12 &&
      Math.abs(centerX(a) - centerX(b)) >= Math.max(width(a), width(b)) * 0.46
    ) {
      bars[index - 1] = {
        ...a,
        left: Math.min(a.left, b.left),
        right: Math.max(a.right, b.right),
        top: Math.min(a.top, b.top),
        bottom: Math.max(a.bottom, b.bottom),
        parts: [...a.parts, ...b.parts],
      };
      bars.splice(index--, 1);
    }
  }
  let sides: [InkInput, InkInput] | undefined;
  for (const top of bars) {
    for (const bottom of bars) {
      if (
        centerY(bottom) <= centerY(top) ||
        Math.min(width(top), width(bottom)) < scale * 0.18 ||
        !matchingEqualBars(top, bottom, scale)
      ) {
        continue;
      }
      const left = Math.min(top.left, bottom.left);
      const right = Math.max(top.right, bottom.right);
      const remaining = bounds.filter(
        (box) => !top.parts.includes(box) && !bottom.parts.includes(box),
      );
      const lhs = remaining.filter((box) => box.right <= left + scale * 0.12);
      const rhs = remaining.filter((box) => box.left >= right - scale * 0.12);
      if (
        lhs.length + rhs.length === remaining.length &&
        lhs.some((box) => height(box) > 4) &&
        rhs.some((box) => height(box) > 4)
      ) {
        if (sides) {
          return;
        }
        sides = [
          lhs.map((box) => ink[box.index]),
          rhs.map((box) => ink[box.index]),
        ];
      }
    }
  }
  return sides;
};

/** Isolate a small, lowered base only when OCR already saw the logarithm marker. */
export const logarithmInkParts = (
  ink: InkInput,
): [InkInput, InkInput, InkInput] | undefined => {
  const ordered = boxes(ink).sort((a, b) => a.left - b.left);
  const scale = strokeSize(ordered);
  if (!scale || ordered.length < 5 || ordered.length > 30) {
    return;
  }
  const parts: [InkInput, InkInput, InkInput][] = [];
  for (let index = 3; index < ordered.length - 1; index++) {
    const base = ordered[index];
    const name = ordered.slice(0, index);
    const argument = ordered.slice(index + 1);
    const left = name.at(-1)!;
    const right = argument.reduce((tallest, box) =>
      height(box) > height(tallest) ? box : tallest,
    );
    if (
      height(base) > 4 &&
      height(base) <= scale * 0.48 &&
      width(base) <= scale * 0.9 &&
      Math.max(...name.map((box) => box.right)) <= base.left + scale * 0.12 &&
      base.right <= argument[0].left + scale * 0.12 &&
      centerY(base) >= Math.max(centerY(left), centerY(right)) + scale * 0.18
    ) {
      const strokes = (boxes: StrokeBox[]) =>
        boxes.sort((a, b) => a.index - b.index).map((box) => ink[box.index]);
      parts.push([strokes(name), [ink[base.index]], strokes(argument)]);
    }
  }
  return parts.length === 1 ? parts[0] : undefined;
};

const sameCenter = (a: StrokeBox, b: StrokeBox, limit: number) =>
  Math.abs(centerX(a) - centerX(b)) <= limit &&
  Math.abs(centerY(a) - centerY(b)) <= limit;

const operatorInk = (ink: InkInput, bounds: StrokeBox[]) => {
  const typical = strokeSize(bounds);
  const signs: WrittenOperator[] = divisionSigns(bounds, typical).map(
    ({ bar, top, bottom }) => ({ symbol: "/", parts: [bar, top, bottom] }),
  );
  const used = new Set(signs.flatMap(({ parts }) => parts));
  const add = (symbol: Operator, ...parts: StrokeBox[]) => {
    signs.push({ symbol, parts });
    parts.forEach((part) => used.add(part));
  };
  const slopes = bounds.map((box) => lineSlope(ink[box.index]));
  for (const [index, box] of bounds.entries()) {
    if (used.has(box) || slopes[index] === undefined) {
      continue;
    }
    const cross = bounds.find((other, j) => {
      if (
        box === other ||
        used.has(other) ||
        slopes[j] === undefined ||
        !sameCenter(
          box,
          other,
          Math.min(
            Math.max(width(box), height(box)),
            Math.max(width(other), height(other)),
          ) * 0.26,
        )
      ) {
        return false;
      }
      if (flat(box)) {
        return (
          vertical(other) &&
          height(other) >= width(box) * 0.4 &&
          height(other) <= width(box) * 2
        );
      }
      return (
        Math.abs(slopes[index]!) >= 0.45 &&
        Math.abs(slopes[index]!) <= 2.8 &&
        Math.abs(slopes[j]!) >= 0.45 &&
        Math.abs(slopes[j]!) <= 2.8 &&
        Math.sign(slopes[index]!) !== Math.sign(slopes[j]!) &&
        Math.min(width(box), width(other)) >=
          Math.max(width(box), width(other)) * 0.55
      );
    });
    if (cross) {
      add(flat(box) ? "+" : "*", box, cross);
    }
  }
  for (const [index, box] of bounds.entries()) {
    if (
      used.has(box) ||
      slopes[index] === undefined ||
      bounds.some(
        (other) =>
          other !== box && other.left <= box.right && other.right >= box.left,
      )
    ) {
      continue;
    }
    if (flat(box) && width(box) <= typical * 1.25) {
      add("-", box);
    }
  }
  return signs;
};

// Two crossing diagonals can also be the base of a written power.
export const hasSingleWrittenX = (right: InkInput) =>
  right.length === 2 && operatorInk(right, boxes(right))[0]?.symbol === "*";

const hookedOne = (stroke: InkInput[number], box: StrokeBox) => {
  if (!vertical(box) || stroke.length < 3) {
    return false;
  }
  const size = height(box);
  const points =
    stroke[0][1] <= stroke.at(-1)![1] ? stroke : stroke.slice().reverse();
  const tip = points.findIndex(([, y]) => y === box.top);
  const [tipX] = points[tip];
  const [startX] = points[0];
  const [, endY] = points.at(-1)!;
  return (
    tip > 0 &&
    tipX - startX >= size * 0.1 &&
    box.bottom - endY <= size * 0.08 &&
    points.slice(0, tip).every(([x, y], index) => {
      const [nextX, nextY] = points[index + 1];
      return (
        y - box.top <= size * 0.28 &&
        nextX >= x - size * 0.04 &&
        nextY <= y + size * 0.04
      );
    }) &&
    points.slice(tip + 1).every(([x, y], index) => {
      const previousY = points[tip + index][1];
      return Math.abs(x - tipX) <= size * 0.08 && y >= previousY - size * 0.04;
    })
  );
};

/** Check isolated number strokes only when the ink also defines their arithmetic context. */
const recognizeOnes = (ink: InkInput, allowTilt: boolean) => {
  const bounds = boxes(ink);
  if (
    !bounds.length ||
    bounds.length !== ink.length ||
    !bounds.every((box) => {
      const stroke = ink[box.index];
      const slope = Math.abs(lineSlope(stroke) ?? 0);
      return (
        (vertical(box) &&
          width(box) <= Math.max(2, height(box) * 0.135) &&
          slope >= 6) ||
        (allowTilt && height(box) >= 18 && slope >= 3 && slope < 6) ||
        hookedOne(stroke, box)
      );
    })
  ) {
    return;
  }
  const tallest = Math.max(...bounds.map(height));
  const sorted = bounds.sort((a, b) => a.left - b.left);
  return sorted.every(
    (box, index) =>
      height(box) >= tallest * 0.68 &&
      Math.abs(centerY(box) - centerY(sorted[0])) <= tallest * 0.25 &&
      (index === 0 ||
        (box.left > sorted[index - 1].right &&
          box.left - sorted[index - 1].right < tallest * 0.62)),
  )
    ? "1".repeat(bounds.length)
    : undefined;
};

export const inkOnes = (ink: InkInput) => recognizeOnes(ink, false);
export const columnInkOnes = (ink: InkInput) => recognizeOnes(ink, true);

/** Recover only detached, geometrically verified signs. Ink between signs stays with OCR. */
export const arithmeticInk = (input: InkInput, prefix = false) => {
  if (!input.length || input.length > 115) {
    return;
  }
  const bounds = boxes(input);
  const typical = strokeSize(bounds);
  const signs = operatorInk(input, bounds)
    .map(({ symbol, parts }) => ({
      symbol,
      parts,
      left: Math.min(...parts.map((part) => part.left)),
      right: Math.max(...parts.map((part) => part.right)),
      y: centerY(parts[0]),
    }))
    .sort((a, b) => a.left - b.left);
  const used = new Set(signs.flatMap(({ parts }) => parts));
  const operands = bounds
    .filter((box) => !used.has(box))
    .sort((a, b) => a.left - b.left);
  const spans = (box: StrokeBox | undefined, y: number) =>
    box &&
    height(box) >= typical * 0.5 &&
    box.top - 2 <= y &&
    box.bottom + 2 >= y;
  const backwards = [...operands].reverse();
  const operators = signs.filter((sign) => {
    const left = backwards.find((box) => box.right < sign.left);
    const right = operands.find((box) => box.left > sign.right);
    return (
      spans(right, sign.y) &&
      (spans(left, sign.y) || (prefix && !left)) &&
      !operands.some((box) => box.left <= sign.right && box.right >= sign.left)
    );
  });
  if (!operators.length || (prefix && operators.length !== 1)) {
    return;
  }
  const operatorParts = new Set(operators.flatMap(({ parts }) => parts));
  const groups: InkInput[] = Array.from(
    { length: operators.length + 1 },
    () => [],
  );
  for (const box of bounds) {
    if (!operatorParts.has(box)) {
      groups[
        operators.filter((operator) => operator.right < box.left).length
      ].push(input[box.index]);
    }
  }
  if (
    groups.slice(1).some((group) => !group.length) ||
    prefix === !!groups[0].length
  ) {
    return;
  }
  return { groups, operators: operators.map(({ symbol }) => symbol) };
};

const besideBase = (base: StrokeBox, small: StrokeBox) =>
  base !== small &&
  height(small) > 4 &&
  height(small) <= height(base) * 0.6 &&
  // A wide, slanted bar of '=' or '+' can sit above a glyph's midpoint.
  // Such a bar is not evidence of a separate raised or lowered operand.
  (height(small) >= width(small) * 0.32 ||
    width(small) <= height(base) * 0.35) &&
  small.left >= base.right - height(base) * 0.2 &&
  small.left <= base.right + height(base) * 0.6;

const raised = (base: StrokeBox, small: StrokeBox) =>
  small.bottom <= base.top + height(base) * 0.55 &&
  small.bottom >= base.top - height(base) * 0.65;

const sharesBaseline = (
  base: StrokeBox,
  small: StrokeBox,
  bounds: StrokeBox[],
) =>
  bounds.some(
    (other) =>
      other !== base &&
      other !== small &&
      height(other) >= height(base) * 0.72 &&
      Math.abs(other.bottom - base.bottom) <= height(base) * 0.18 &&
      centerX(other) >= small.left &&
      centerX(other) <= small.right &&
      other.top <= small.bottom &&
      other.bottom >= small.top,
  );

/** Isolate a raised group and keep any return to the baseline as a separate row segment. */
const powerInk = (input: InkInput) => {
  const bounds = boxes(input).sort((a, b) => a.left - b.left);
  for (const base of bounds) {
    const first = bounds.find(
      (box) =>
        besideBase(base, box) &&
        raised(base, box) &&
        !sharesBaseline(base, box, bounds),
    );
    if (
      !first ||
      bounds.some(
        (box) =>
          box.left < first.left &&
          box.right > first.left &&
          !(besideBase(box, first) && raised(box, first)),
      )
    ) {
      continue;
    }
    const suffix = bounds.filter((box) => box.left >= first.left);
    const returnToBaseline = suffix.findIndex((box) => !raised(base, box));
    const raisedGroup =
      returnToBaseline < 0 ? suffix : suffix.slice(0, returnToBaseline);
    if (!raisedGroup.length) {
      continue;
    }
    const right = Math.max(...raisedGroup.map((box) => box.right));
    const tail = returnToBaseline < 0 ? [] : suffix.slice(returnToBaseline);
    if (tail.some((box) => box.left < right - 2)) {
      continue;
    }
    const exponent = new Set(raisedGroup.map((box) => box.index));
    const remainder = new Set(tail.map((box) => box.index));
    return {
      base: input.filter(
        (_, index) => !exponent.has(index) && !remainder.has(index),
      ),
      exponent: input.filter((_, index) => exponent.has(index)),
      tail: input.filter((_, index) => remainder.has(index)),
    };
  }
};

// A check mark alone has no roof. For a standalone radical, every other
// stroke must lie under the roof; an index, prefix or suffix stays separate.
const radicalOperands = (input: InkInput, bounds: StrokeBox[]) => {
  for (const box of [...bounds].sort((a, b) => width(b) - width(a))) {
    const stroke = input[box.index];
    const h = height(box);
    if (h < 10 || stroke.length < 3) {
      continue;
    }
    const bottom = stroke.findIndex((point) => point[1] === box.bottom);
    if (bottom < 1 || box.bottom - stroke[0][1] < h * 0.16) {
      continue;
    }
    const roof = stroke.findIndex(
      ([x, y], index) =>
        index > bottom && y <= box.top + h * 0.15 && x > stroke[bottom][0],
    );
    if (roof < 0) {
      continue;
    }
    const start = stroke[roof][0];
    const separate =
      roof === stroke.length - 1
        ? bounds.find(
            (part) =>
              part !== box &&
              Math.abs(part.left - start) <= h * 0.2 &&
              Math.abs(centerY(part) - box.top) <= h * 0.15 &&
              height(part) <= Math.max(3, h * 0.15) &&
              width(part) >= h * 0.4,
          )
        : undefined;
    const end = separate?.right ?? stroke[stroke.length - 1][0];
    if (
      end - start < h * 0.4 ||
      !stroke.slice(roof).every((point) => point[1] <= box.top + h * 0.2)
    ) {
      continue;
    }
    const operands = bounds.filter(
      (operand) =>
        operand !== box &&
        operand !== separate &&
        operand.left >= start - h * 0.1 &&
        operand.right <= end + h * 0.12 &&
        operand.top >= box.top + h * 0.12 &&
        operand.bottom <= box.bottom + h * 0.3,
    );
    if (operands.some((operand) => height(operand) > 4)) {
      return { shell: box, roof: separate, operands };
    }
  }
};

const fractionSides = (bar: StrokeBox, bounds: StrokeBox[]) => {
  if (width(bar) < 12 || height(bar) > Math.max(3, width(bar) * 0.05)) {
    return;
  }
  const overlapping = bounds.filter(
    (box) =>
      box !== bar &&
      Math.min(box.right, bar.right) - Math.max(box.left, bar.left) >=
        width(box) * 0.5 &&
      (width(box) > 0 || (box.left >= bar.left && box.right <= bar.right)),
  );
  const above = overlapping.filter((box) => box.bottom < bar.top);
  const below = overlapping.filter((box) => box.top > bar.bottom);
  if (
    above.some((box) => height(box) > 4) &&
    below.some((box) => height(box) > 4)
  ) {
    return { above, below };
  }
};

type MathInkPart = InkInput | string;

const enclosingParentheses = (ink: InkInput, bounds: StrokeBox[]) => {
  const candidates = bounds.flatMap((box) => {
    const stroke = ink[box.index];
    const h = height(box);
    const w = width(box);
    if (stroke.length < 4 || h < 10 || w < h * 0.09 || w > h * 0.55) {
      return [];
    }
    const first = stroke[0];
    const last = stroke.at(-1)!;
    if (Math.abs(first[1] - last[1]) < h * 0.85) {
      return [];
    }
    const middle = stroke.filter(
      ([, y]) => Math.abs(y - centerY(box)) < h * 0.19,
    );
    if (!middle.length) {
      return [];
    }
    const endpoints = (first[0] + last[0]) / 2;
    const bend =
      middle.reduce((sum, [x]) => sum + x, 0) / middle.length - endpoints;
    return Math.abs(bend) >= w * 0.46 &&
      Math.abs(first[0] - last[0]) <= w * 0.45
      ? [{ box, left: bend < 0 }]
      : [];
  });
  for (const open of candidates
    .filter(({ left }) => left)
    .sort((a, b) => a.box.left - b.box.left)) {
    for (const close of candidates
      .filter(({ left }) => !left)
      .sort((a, b) => b.box.right - a.box.right)) {
      const span = height(open.box);
      if (
        close.box.left <= open.box.right ||
        Math.abs(centerY(open.box) - centerY(close.box)) > span * 0.2 ||
        Math.abs(height(close.box) - span) > span * 0.28
      ) {
        continue;
      }
      const owned = bounds.filter(
        (box) =>
          box.left >= open.box.right - 2 && box.right <= close.box.left + 2,
      );
      if (
        owned.length &&
        owned.every(
          (box) =>
            box.top >= open.box.top - span * 0.12 &&
            box.bottom <= open.box.bottom + span * 0.12,
        )
      ) {
        return { open: open.box, close: close.box, owned };
      }
    }
  }
};

/** An ordered LaTeX template with untouched stroke groups for each ordinary row. */
export const mathInkLayout = (input: InkInput): MathInkPart[] | undefined => {
  if (input.length > 96) {
    return;
  }
  const visit = (ink: InkInput, depth: number): MathInkPart[] => {
    if (!ink.length || depth >= 5) {
      return ink.length ? [ink] : [];
    }
    const bounds = boxes(ink);
    if (bounds.length !== ink.length) {
      return [ink];
    }
    const compose = (owned: StrokeBox[], center: MathInkPart[]) => {
      const indices = new Set(owned.map((box) => box.index));
      const left = Math.min(...owned.map((box) => box.left));
      const right = Math.max(...owned.map((box) => box.right));
      const before: InkInput = [];
      const after: InkInput = [];
      for (const box of bounds) {
        if (!indices.has(box.index)) {
          if (box.right <= left + 2) {
            before.push(ink[box.index]);
          } else if (box.left >= right - 2) {
            after.push(ink[box.index]);
          } else {
            return;
          }
        }
      }
      return [
        ...visit(before, depth + 1),
        ...center,
        ...visit(after, depth + 1),
      ];
    };
    for (const { bar, top, bottom } of divisionSigns(
      bounds,
      strokeSize(bounds),
    )) {
      const result = compose([bar, top, bottom], ["/"]);
      if (result && result.length > 1) {
        return result;
      }
    }
    const group = enclosingParentheses(ink, bounds);
    if (group) {
      const result = compose(
        [group.open, ...group.owned, group.close],
        [
          "(",
          ...visit(
            group.owned.map((box) => ink[box.index]),
            depth + 1,
          ),
          ")",
        ],
      );
      if (result) {
        return result;
      }
    }
    for (const bar of [...bounds].sort((a, b) => width(b) - width(a))) {
      const sides = fractionSides(bar, bounds);
      if (sides) {
        const result = compose(
          [bar, ...sides.above, ...sides.below],
          [
            "\\frac{",
            ...visit(
              sides.above.map((box) => ink[box.index]),
              depth + 1,
            ),
            "}{",
            ...visit(
              sides.below.map((box) => ink[box.index]),
              depth + 1,
            ),
            "}",
          ],
        );
        if (result) {
          return result;
        }
      }
    }
    const radical = radicalOperands(ink, bounds);
    if (radical) {
      const shell = radical.shell;
      const hasIndex = bounds.some(
        (box) =>
          box !== shell &&
          box.right <= shell.left + width(shell) * 0.35 &&
          box.right >= shell.left - height(shell) * 0.35 &&
          height(box) <= height(shell) * 0.65 &&
          box.bottom <= shell.top + height(shell) * 0.25,
      );
      const result =
        !hasIndex &&
        compose(
          [
            radical.shell,
            ...(radical.roof ? [radical.roof] : []),
            ...radical.operands,
          ],
          [
            "\\sqrt{",
            ...visit(
              radical.operands.map((box) => ink[box.index]),
              depth + 1,
            ),
            "}",
          ],
        );
      if (result) {
        return result;
      }
    }
    const power = powerInk(ink);
    if (power) {
      return [
        ...visit(power.base, depth + 1),
        "^{",
        ...visit(power.exponent, depth + 1),
        "}",
        ...visit(power.tail, depth + 1),
      ];
    }
    return [ink];
  };
  const parts = visit(input, 0);
  return parts.length > 1 &&
    parts.filter((part) => typeof part !== "string").length <= 8
    ? parts
    : undefined;
};

/** Ordinary text recognizers must not flatten a fraction or a raised/lowered
 * operand into another valid but incorrect horizontal calculation. */
const mathStructure = (input: InkInput) => {
  const ending = calculationInk(input);
  const structuralInk =
    ending.complete && ending.strokes === input
      ? input.slice(0, -2)
      : ending.strokes;
  const bounds = boxes(structuralInk);
  const columnRows = columnInkRows(input);
  const rowByStroke = new Map(
    columnRows?.flatMap((row, index) =>
      row.map((stroke) => [stroke, index] as const),
    ),
  );
  const sizes = bounds
    .map(height)
    .filter((size) => size > 4)
    .sort((a, b) => a - b);
  const typical = sizes[Math.floor(sizes.length / 2)] || 0;
  const division = divisionSigns(bounds, typical).length > 0;
  const radical = radicalOperands(structuralInk, bounds) !== undefined;
  const fraction = bounds.some((bar) => fractionSides(bar, bounds));
  const parentheses = enclosingParentheses(structuralInk, bounds);
  const symbols = parentheses
    ? bounds.filter(
        (box) => box !== parentheses.open && box !== parentheses.close,
      )
    : bounds;
  const script = symbols.some(
    (small) =>
      height(small) > 4 &&
      symbols.some(
        (base) =>
          base !== small &&
          (!columnRows ||
            rowByStroke.get(structuralInk[base.index]) ===
              rowByStroke.get(structuralInk[small.index])) &&
          besideBase(base, small) &&
          !sharesBaseline(base, small, symbols) &&
          (raised(base, small) ||
            (small.top >= base.bottom - height(base) * 0.2 &&
              small.top <= base.bottom + height(base) * 0.65)),
      ),
  );
  const group = (fraction || script || radical) && !!parentheses;
  return { fraction, script, division, radical, group };
};

export const hasStructuredMathInk = (input: InkInput) => {
  const { fraction, script, division, radical } = mathStructure(input);
  const ending = calculationInk(input);
  return (
    radical ||
    fraction ||
    script ||
    division ||
    (ending.complete && ending.strokes !== input)
  );
};

export const preservesMathInkStructure = (input: InkInput, text: string) => {
  const { fraction, script, division, radical, group } = mathStructure(input);
  return (
    (!group || /\([^\r\n]+\)|\[[^\r\n]+\]/.test(text)) &&
    (!radical || /[√∛]|\\sqrt\b|\b(?:sqrt|cbrt|nthRoot)\s*\(/.test(text)) &&
    (!fraction || /\\(?:d?frac|over)\b|\//.test(text)) &&
    (!division || /[÷/∕／]|\\(?:div|d?frac|over)(?![A-Za-z])/.test(text)) &&
    (!script || /[_^⁰¹²³⁴⁵⁶⁷⁸⁹₀-₉°]|\\sqrt\b/.test(text))
  );
};
