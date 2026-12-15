import {
  calculationInk,
  functionInkSides,
  columnInkRows,
  hasStructuredMathInk,
  mathInkLayout,
  preservesMathInkStructure,
  arithmeticInk,
  inkOnes,
} from "./calculationInk";
import { inkRecognitionDelay } from "./inkRecognition";

import type { InkInput } from "./digitalInk";

const equals: InkInput = [
  [
    [10, 20],
    [20, 60],
  ],
  [
    [40, 20],
    [50, 60],
  ],
  [
    [80, 35],
    [105, 35],
  ],
  [
    [80, 45],
    [105, 45],
  ],
];
const vertical: InkInput = [
  [
    [20, 10],
    [30, 40],
  ],
  [
    [20, 65],
    [30, 95],
  ],
  [
    [0, 105],
    [70, 105],
  ],
];
const fraction: InkInput = [
  [
    [20, 10],
    [35, 35],
  ],
  [
    [10, 45],
    [55, 45],
  ],
  [
    [20, 55],
    [35, 80],
  ],
];

afterEach(() => vi.useRealTimers());

it("keeps ambiguous letters when the ink does not contain two operands and a separate plus", () => {
  const sum: InkInput = [
    [
      [0, 0],
      [0, 80],
    ],
    [
      [30, 40],
      [70, 40],
    ],
    [
      [50, 20],
      [50, 60],
    ],
    [
      [100, 0],
      [100, 80],
    ],
  ];
  expect(arithmeticInk(sum.slice(1))).toBeUndefined();
  expect(
    arithmeticInk(sum.filter((_, index) => index !== 2))?.operators,
  ).toEqual(["-"]);
  expect(
    arithmeticInk([sum[0], [...sum[1], ...sum[2]], sum[3]]),
  ).toBeUndefined();
  expect(arithmeticInk(sum)?.operators).toEqual(["+"]);
  expect(arithmeticInk(sum)?.groups.map(inkOnes)).toEqual(["1", "1"]);
});

it("submits explicit math endings without waiting through the ordinary pause", async () => {
  vi.useFakeTimers();
  for (const ink of [equals, vertical]) {
    expect(calculationInk(ink).complete).toBe(true);
    expect(inkRecognitionDelay("calculation", ink)).toBe(80);
    expect(vi.getTimerCount()).toBe(0);
  }
  expect(calculationInk(equals).strokes).toBe(equals);
  expect(calculationInk(vertical).strokes).toEqual(vertical.slice(0, 2));
});

it("keeps both operand rows when the rule rises toward the right", () => {
  const ink: InkInput = [
    [
      [40, 16],
      [47, 40],
    ],
    [
      [64, 15],
      [67, 41],
    ],
    [
      [12, 70],
      [30, 67],
    ],
    [
      [21, 61],
      [21, 78],
    ],
    [
      [51, 59],
      [70, 62],
      [56, 77],
      [75, 76],
    ],
    [
      [12, 100],
      [40, 95],
      [72, 89],
      [92, 84],
    ],
  ];
  expect(calculationInk(ink)).toEqual({
    complete: true,
    strokes: ink.slice(0, -1),
  });
  expect(columnInkRows(ink)).toEqual([ink.slice(0, 2), ink.slice(2, 5)]);
});

it("recovers the enclosing parentheses around a two-dimensional fraction", () => {
  const ink: InkInput = [
    [
      [17, 5],
      [11, 17],
      [8, 44],
      [11, 68],
      [17, 86],
    ],
    [
      [94, 6],
      [100, 18],
      [103, 45],
      [100, 69],
      [94, 85],
    ],
    [
      [48, 12],
      [57, 35],
    ],
    [
      [33, 43],
      [79, 43],
    ],
    [
      [48, 55],
      [60, 74],
    ],
  ];
  expect(mathInkLayout(ink)).toEqual([
    "(",
    "\\frac{",
    [ink[2]],
    "}{",
    [ink[4]],
    "}",
    ")",
  ]);
  expect(preservesMathInkStructure(ink, "1/2")).toBe(false);
  expect(preservesMathInkStructure(ink, "(\\frac{1}{2})")).toBe(true);
});

it("retains fraction bars, single minus signs, and incomplete equals signs", () => {
  for (const ink of [fraction, equals.slice(0, -1), equals.slice(0, 2)]) {
    expect(calculationInk(ink)).toEqual({ complete: false, strokes: ink });
    expect(inkRecognitionDelay("calculation", ink)).toBe(560);
  }
});

it("requires mathematical structure in the transcription of fractions or scripts", () => {
  expect(hasStructuredMathInk(fraction)).toBe(true);
  expect(preservesMathInkStructure(fraction, "12+3")).toBe(false);
  expect(preservesMathInkStructure(fraction, String.raw`\frac{1}{2}`)).toBe(
    true,
  );
  const power: InkInput = [
    [
      [10, 30],
      [25, 70],
    ],
    [
      [30, 12],
      [40, 30],
    ],
  ];
  expect(hasStructuredMathInk(power)).toBe(true);
  expect(preservesMathInkStructure(power, "23")).toBe(false);
  expect(preservesMathInkStructure(power, "2^{3}")).toBe(true);
  expect(hasStructuredMathInk(equals)).toBe(false);
  expect(hasStructuredMathInk(vertical)).toBe(true);
});

it("preserves the two dots of division instead of accepting a minus transcription", () => {
  const strokes: InkInput = [
    [
      [10, 10],
      [25, 50],
    ],
    [
      [45, 30],
      [65, 30],
    ],
    [[55, 22]],
    [[55, 38]],
    [
      [85, 10],
      [100, 50],
    ],
  ];
  expect(hasStructuredMathInk(strokes)).toBe(true);
  expect(preservesMathInkStructure(strokes, "12-3")).toBe(false);
  expect(preservesMathInkStructure(strokes, "12+3")).toBe(false);
  for (const value of [
    "12÷3",
    "12/3",
    String.raw`12\div3`,
    String.raw`\frac{12}{3}`,
  ]) {
    expect(preservesMathInkStructure(strokes, value)).toBe(true);
  }
  expect(
    hasStructuredMathInk(
      strokes.filter((_, index) => index !== 2 && index !== 3),
    ),
  ).toBe(false);
});

it("keeps unequal-height vertical operand rows out of superscript rejection", () => {
  const strokes: InkInput = [
    [
      [25, 10],
      [29, 20],
    ],
    [
      [25, 35],
      [30, 65],
    ],
    [
      [3, 50],
      [13, 50],
    ],
    [
      [8, 45],
      [8, 55],
    ],
    [
      [0, 75],
      [50, 75],
    ],
  ];
  const rows = columnInkRows(strokes);
  expect(rows).toEqual([[strokes[0]], [strokes[1], strokes[2], strokes[3]]]);
  expect(hasStructuredMathInk(strokes)).toBe(true);
  expect(preservesMathInkStructure(strokes, "1\n+3")).toBe(true);
});

it("recognizes a slanted final rule below a handwritten single-digit sum", () => {
  const strokes: InkInput = [
    [
      [28, 8],
      [31, 40],
    ],
    [
      [9, 60],
      [21, 60],
    ],
    [
      [15, 54],
      [15, 66],
    ],
    [
      [28, 46],
      [31, 77],
    ],
    [
      [3, 78],
      [47, 84],
    ],
  ];
  expect(columnInkRows(strokes)).toEqual([[strokes[0]], strokes.slice(1, 4)]);
  expect(calculationInk(strokes).strokes).toEqual(strokes.slice(0, 4));
  expect(preservesMathInkStructure(strokes, "1\n+1")).toBe(true);
});

it("preserves an external factor and does not drop a possible radical index", () => {
  const radical: InkInput = [
    [
      [5, 28],
      [10, 32],
      [14, 42],
      [22, 10],
      [55, 10],
    ],
    [
      [30, 23],
      [35, 18],
      [35, 42],
    ],
  ];
  expect(
    mathInkLayout([radical[0].slice(0, 4), radical[0].slice(3), radical[1]]),
  ).toEqual(["\\sqrt{", [radical[1]], "}"]);
  expect(mathInkLayout(radical)).toEqual(["\\sqrt{", [radical[1]], "}"]);
  expect(
    mathInkLayout([
      [
        [1, 3],
        [5, 12],
      ],
      ...radical,
    ]),
  ).toBeUndefined();
  const factor: InkInput[number] = [
    [60, 20],
    [70, 40],
  ];
  expect(mathInkLayout([...radical, factor])).toEqual([
    "\\sqrt{",
    [radical[1]],
    "}",
    [factor],
  ]);
});

it("keeps a return to the baseline outside a raised term inside a fraction", () => {
  const x: InkInput[number] = [
    [20, 20],
    [31, 38],
  ];
  const power: InkInput[number] = [
    [37, 12],
    [42, 20],
  ];
  const plus: InkInput[number] = [
    [48, 30],
    [59, 30],
  ];
  const one: InkInput[number] = [
    [62, 19],
    [62, 39],
  ];
  const bar: InkInput[number] = [
    [10, 47],
    [72, 47],
  ];
  const two: InkInput[number] = [
    [30, 56],
    [38, 66],
    [28, 76],
  ];
  expect(mathInkLayout([x, power, plus, one, bar, two])).toEqual([
    "\\frac{",
    [x],
    "^{",
    [power],
    "}",
    [plus, one],
    "}{",
    [two],
    "}",
  ]);
});

it.each([3, 5, 12])(
  "recovers all ambiguous ones in a %i-term sum only with the complete ink",
  (count) => {
    const strokes: InkInput = [];
    for (let index = 0; index < count; index++) {
      const x = index * 100;
      strokes.push([
        [x, 0],
        [x, 80],
      ]);
      if (index < count - 1) {
        strokes.push(
          [
            [x + 30, 40],
            [x + 70, 40],
          ],
          [
            [x + 50, 20],
            [x + 50, 60],
          ],
        );
      }
    }
    const math = arithmeticInk(strokes);
    expect(math?.operators).toEqual(Array(count - 1).fill("+"));
    expect(math?.groups.map(inkOnes)).toEqual(Array(count).fill("1"));
    expect(arithmeticInk(strokes.slice(0, -1))?.groups).toHaveLength(count - 1);
  },
);

// Traced from the supplied screenshots. The bitmap contains no timing metadata.
it("completes the skewed and unequal equals after the supplied handwritten 1+1", () => {
  const sum: InkInput = [
    [
      [261, 264],
      [254, 350],
      [253, 384],
      [260, 397],
    ],
    [
      [321, 318],
      [376, 322],
      [453, 322],
    ],
    [
      [378, 272],
      [373, 350],
      [370, 394],
      [375, 413],
    ],
    [
      [495, 279],
      [489, 341],
      [492, 382],
    ],
    [
      [575, 326],
      [633, 318],
      [690, 315],
      [703, 319],
    ],
    [
      [594, 378],
      [625, 374],
      [651, 371],
    ],
  ];
  expect(calculationInk(sum).complete).toBe(true);
  const terms = arithmeticInk(sum.slice(0, -2));
  expect(terms?.groups.map(inkOnes)).toEqual(["1", "1"]);
  expect(terms?.operators).toEqual(["+"]);
});

it("separates the handwritten y=x² at an equals sign drawn in three strokes", () => {
  const left: InkInput = [
    [
      [283, 477],
      [302, 523],
      [316, 543],
      [335, 529],
      [350, 491],
      [358, 442],
    ],
    [
      [358, 442],
      [360, 517],
      [366, 580],
      [358, 629],
      [355, 638],
      [288, 574],
    ],
  ];
  const right: InkInput = [
    [
      [549, 430],
      [578, 456],
      [617, 522],
      [660, 597],
      [679, 614],
      [693, 595],
    ],
    [
      [677, 432],
      [631, 490],
      [566, 567],
      [513, 635],
    ],
    [
      [679, 383],
      [708, 396],
      [724, 418],
      [722, 444],
      [728, 458],
      [773, 456],
      [807, 447],
    ],
  ];
  const ink: InkInput = [
    ...left,
    [
      [420, 507],
      [483, 501],
      [526, 497],
    ],
    [
      [414, 580],
      [442, 572],
    ],
    [
      [436, 581],
      [464, 578],
      [493, 573],
    ],
    ...right,
  ];
  expect(functionInkSides(ink)).toEqual([left, right]);
  // Use the same recorded strokes before and after adding the exponent.
  expect(inkRecognitionDelay("function", ink.slice(0, -1))).toBe(800);
  expect(inkRecognitionDelay("function", ink.slice(0, -2))).toBe(800);
  expect(inkRecognitionDelay("function", ink)).toBe(800);
  expect(inkRecognitionDelay("function", left)).toBe(
    inkRecognitionDelay("function"),
  );
  expect(hasStructuredMathInk(right)).toBe(true);
  expect(mathInkLayout(right)).toEqual([
    right.slice(0, 2),
    "^{",
    right.slice(2),
    "}",
  ]);
});

it("accepts paired slanted terminal strokes but not a crossing mark", () => {
  const operands = equals.slice(0, 2);
  expect(
    inkRecognitionDelay("calculation", [
      ...operands,
      [
        [80, 35],
        [105, 25],
      ],
      [
        [80, 46],
        [105, 36],
      ],
    ]),
  ).toBe(80);
  expect(
    calculationInk([
      ...operands,
      [
        [80, 35],
        [105, 25],
      ],
      [
        [80, 36],
        [105, 46],
      ],
    ]).complete,
  ).toBeFalsy();
});
