import {
  calculationInk,
  columnInkRows,
  hasStructuredMathInk,
  mathInkLayout,
  preservesMathInkStructure,
  numericSumCandidate,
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
  expect(numericSumCandidate(sum.slice(1), "I+1")).toBe("I+1");
  expect(
    numericSumCandidate(
      sum.filter((_, index) => index !== 2),
      "I+1",
    ),
  ).toBe("I+1");
  expect(
    numericSumCandidate([sum[0], [...sum[1], ...sum[2]], sum[3]], "I+1"),
  ).toBe("I+1");
  expect(numericSumCandidate(sum, "x+l")).toBe("x+l");
  expect(numericSumCandidate(sum, "1+1")).toBe("1+1");
});

it("starts and commits immediately after an explicit ending, without an additional completion delay", async () => {
  vi.useFakeTimers();
  for (const ink of [equals, vertical]) {
    expect(calculationInk(ink).complete).toBe(true);
    expect(inkRecognitionDelay("calculation", ink)).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  }
  expect(calculationInk(equals).strokes).toBe(equals);
  expect(calculationInk(vertical).strokes).toEqual(vertical.slice(0, 2));
});

it("retains fraction bars, single minus signs, and incomplete equals signs", () => {
  for (const ink of [fraction, equals.slice(0, -1), equals.slice(0, 2)]) {
    expect(calculationInk(ink)).toEqual({ complete: false, strokes: ink });
    expect(inkRecognitionDelay("calculation", ink)).toBe(350);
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
    const candidate = `${Array.from(
      { length: count },
      (_, index) => ["I", "l", "|"][index % 3],
    ).join("+")}=`;
    expect(numericSumCandidate(strokes, candidate)).toBe(
      `${Array(count).fill("1").join("+")}=`,
    );
    expect(numericSumCandidate(strokes.slice(0, -1), candidate)).toBe(
      candidate,
    );
  },
);
