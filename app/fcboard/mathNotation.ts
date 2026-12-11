import { recognitionPattern } from "./recognitionVocabulary";
import { scientificNotation } from "./scientificNotation";

export const hasLatexMath = (input: string) => /\\(?:[A-Za-z]+|%)/.test(input);

export const unwrapMathColumn = (input: string) => {
  const column = input
    .trim()
    .match(
      /^\\begin\{(array|aligned)\}(?:\{[rlc ]+\})?([\s\S]*?)\\end\{\1\}\s*=?$/,
    );
  // Vision models commonly retain a written column as a LaTeX array. Only its
  // explicit rows/bar are normalized; the existing operand/operator checks below
  // still reject missing signs, matrices, answers and ambiguous arrangements.
  if (column) {
    return column[2]
      .replace(/\\hline\b/g, "\n----\n")
      .replace(/\\\\/g, "\n")
      .replace(/&/g, "");
  }
  return input;
};

/** Unsupported or ambiguous layouts stay ink; numerical work belongs to the engine. */
export const mathNotation = (input: string): string => {
  if (input.length > 500) {
    throw new Error("Math input is too long");
  }
  input = unwrapMathColumn(input);
  let text = input
    .trim()
    .replace(/^\*?(\d[\d\s.+*/×÷()（）－−-]*[=＝])\*$/, "$1")
    .replace(/[０-９]/g, (digit) => String(digit.charCodeAt(0) - 0xff10))
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/＋/g, "+")
    .replace(/[＝]/g, "=")
    .replace(/[×·]/g, "*")
    .replace(/[÷∕／]/g, "/")
    .replace(/[－−–]/g, "-")
    .replace(/π/g, "pi")
    .replace(
      /[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+/g,
      (power) =>
        `^(${[...power]
          .map((digit) => {
            const index = "⁰¹²³⁴⁵⁶⁷⁸⁹".indexOf(digit);
            return index < 0 ? (digit === "⁺" ? "+" : "-") : String(index);
          })
          .join("")})`,
    )
    .replace(
      /log([₀-₉]+)/gi,
      (_, base: string) =>
        `log_(${[...base]
          .map((digit) => "₀₁₂₃₄₅₆₇₈₉".indexOf(digit))
          .join("")})`,
    )
    .replace(/\^\s*(?:\{\s*\\circ\s*\}|\\circ(?![A-Za-z]))/g, "°")
    .replace(recognitionPattern("mathNotation_0"), "°")
    .replace(/\*\*/g, "^")
    .replace(/∞/g, "Infinity")
    .replace(/≥|\\geq?\b/g, ">=")
    .replace(/≤|\\leq?\b/g, "<=")
    .replace(/\\\(|\\\)|\\\[|\\\]/g, "")
    .replace(/^\$|\$$/g, "")
    .replace(/\\(?:left|right)\b/g, "")
    .replace(/\\(?:cdot|times)\b/g, "*")
    .replace(/\\div(?![A-Za-z])/g, "/")
    // An explicit LaTeX percentage is a fraction. A bare % keeps calculator syntax.
    .replace(/(\d+(?:\.\d*)?|\.\d+)\\%/g, "($1/100)")
    .replace(/\\pi\b/g, "pi")
    .replace(/\\(?:,|;|!|quad\b|qquad\b)/g, " ")
    .replace(
      /\\(sin|cos|tan|asin|acos|atan|sinh|cosh|tanh|sec|csc|cot|log|exp)(?![A-Za-z])/g,
      "$1",
    )
    .replace(/\\ln\b/g, "log");
  text = text
    .replace(
      /\\?\b(arcsin|arccos|arctan|ln)\b/g,
      (_, name: string) =>
        ({ arcsin: "asin", arccos: "acos", arctan: "atan", ln: "log" }[name]!),
    )
    .replace(/(sin|cos|tan)\^\{?-1\}?\s*\(/g, "a$1(")
    .replace(/(?:\\log|log)_\{?(2|10)\}?\s*\(/g, "log$1(")
    .replace(/\\(?:pmod|bmod)\s*\{([^{}]+)\}/g, "%($1)")
    .replace(/\\(?:pmod|bmod)\b/g, "%")
    .replace(/\\(?:lvert|rvert|vert)\b/g, "|")
    .replace(/\|([^|]+)\|/g, "abs($1)")
    .replace(/\\frac\{d\}\{d\s*([xyz])\}/g, "\\derivative_($1)");

  // Rows and columns must be explicit; never infer a matrix from spacing alone.
  text = text.replace(
    /\\begin\{(bmatrix|pmatrix|matrix)\}([\s\S]*?)\\end\{\1\}/g,
    (_, _kind: string, body: string) => {
      const rows = body
        .trim()
        .split(/\\\\/)
        .map((row) => row.trim().split("&"));
      if (
        !rows.length ||
        rows.length > 12 ||
        rows.some(
          (row) =>
            row.length !== rows[0].length ||
            row.length > 12 ||
            row.some((cell) => !cell.trim()),
        )
      ) {
        throw new Error("Invalid matrix layout");
      }
      return `[${rows.map((row) => row.join(",")).join(";")}]`;
    },
  );
  // Work from the innermost braces out, with a fixed input/iteration budget.
  for (
    let depth = 0;
    depth < 32 && /\\(?:frac|sqrt)|[{}]/.test(text);
    depth++
  ) {
    const previous = text;
    text = text
      .replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "(($1)/($2))")
      .replace(/\\sqrt\[(\d+)\]\{([^{}]+)\}/g, "nthRoot($2,$1)")
      .replace(/\\sqrt\{([^{}]+)\}/g, "sqrt($1)")
      .replace(/([_^])\{([^{}]+)\}/g, "$1($2)")
      .replace(
        /\b((?:sin|cos|tan|sec|cot|csc|asin|acos|atan|sinh|cosh|tanh|exp|log)(?:[_^]\([^()]+\))?)\s*\{([^{}]+)\}/g,
        "$1($2)",
      );
    if (text === previous) {
      break;
    }
  }
  text = scientificNotation(text);
  // Only an explicit differential closes an integral; no guessed variable/bounds.
  const integral = text.match(
    /^\\int(?:_\(([^()]+)\)\^\(([^()]+)\)|_([\w.+-]+)\^([\w.+-]+))?\s*(.+?)\s*(?:\\mathrm\{d\}|d)\s*([xyz])\s*=?$/,
  );
  if (integral) {
    const [, a, b, c, d, body, variable] = integral;
    text =
      a !== undefined || c !== undefined
        ? `defint(${body},${a ?? c},${b ?? d},${variable})`
        : `integrate(${body},${variable})`;
  }
  const limit = text.match(/^\\lim_\(([xyz])\s*\\to\s*([^()]+)\)\s*(.+)$/);
  if (limit) {
    text = `limit(${limit[3]},${limit[1]},${limit[2]})`;
  }
  const derivative = text.match(/^\\derivative_\(([xyz])\)\s*(.+)$/);
  if (derivative) {
    text = `diff(${derivative[2]},${derivative[1]})`;
  }
  const series = text.match(
    /^\\(sum|prod)_\(([a-z])\s*=\s*([^()]+)\)\^\(([^()]+)\)\s*(.+)$/,
  );
  if (series) {
    text = `${series[1] === "sum" ? "sum" : "product"}(${series[5]},${
      series[2]
    },${series[3]},${series[4]})`;
  }
  if (/[{}\\]/.test(text)) {
    throw new Error("Unsupported mathematical notation");
  }
  // Explicit long-division notation puts the divisor before the bracket.
  text = text.replace(
    /^(\d+(?:\.\d+)?)\s*[)⟌]\s*(\d+(?:\.\d+)?)\s*$/,
    "($2)/($1)",
  );
  const rows = text
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter(Boolean);
  if (rows.length > 1 && !text.includes("[")) {
    if (rows.every((row) => /^[^=]+=[^=]+$/.test(row))) {
      return rows.join(";");
    }
    // A vertical sum/product needs an operator on each subsequent operand.
    const operands = rows
      .filter((row) => !/^[-_=─━]{2,}$/.test(row))
      .map((row, index) => (index ? row.replace(/^[xX](?=\s*\d)/, "*") : row));
    if (
      !/^[+-]?\d+(?:\.\d+)?$/.test(operands[0]) ||
      operands.length < 2 ||
      operands.slice(1).some((row) => !/^[+*/-]\s*\d+(?:\.\d+)?$/.test(row))
    ) {
      throw new Error("Ambiguous multiline mathematics");
    }
    text = operands.join("");
  }
  return text.replace(/\s*=\s*$/, "").trim();
};

/** Numeric calculation accepts x as multiplication, while functions retain variable x. */
export const calculationNotation = (input: string) => {
  const expression = mathNotation(input);
  if (expression.includes("=")) {
    return expression;
  }
  const product = expression.replace(/(\d|\))\s*[xX]\s*(?=[\d.(])/g, "$1*");
  // Do not alter a symbolic expression that still contains an independent x.
  return /(^|[^A-Za-z])[xX](?=$|[^A-Za-z])/.test(product)
    ? expression
    : product;
};

const ocrDigits: Record<string, string> = {
  O: "0",
  o: "0",
  D: "0",
  Q: "0",
  I: "1",
  l: "1",
  "|": "1",
  Z: "2",
  z: "2",
  S: "5",
  s: "5",
  B: "8",
  b: "8",
  g: "9",
  q: "9",
};

/** Repair the notation at the OCR boundary, before evaluating or plotting it. */
export const repairMathInk = (
  input: string,
  mode: "calculation" | "function",
  balance = true,
) => {
  let text = input
    .trim()
    .replace(/^(?:\$\$?|\\\(|\\\[)\s*|\s*(?:\$\$?|\\\)|\\\])$/g, "")
    .replace(/[０-９（）＋－＝｛｝．／［］]/g, (symbol) =>
      symbol.normalize("NFKC"),
    )
    .replace(/\\(?:left|right|[Bb]ig[glr]?|displaystyle|textstyle)\b/g, "")
    .replace(/\\(?:mathrm|mathbf|mathit)\{([0-9A-Za-z]+)\}/g, "$1")
    .replace(/([=＝])[?？]+$/, "$1")
    .replace(/(?<![a-z])[_—–~～](?=\s+[\d(])|(?<=\d)[—–~～](?=\d)/gi, "-")
    .replace(/(?<![A-Za-z\\])(?:[s5$][i1l!][nrm])(?=\s*[\d(xπ{])/gi, "sin")
    .replace(/(?<![A-Za-z\\])(?:[c(][o0][s5])(?=\s*[\d(xπ{])/gi, "cos")
    .replace(/(?<![A-Za-z\\])(?:[t+][a@][nrm])(?=\s*[\d(xπ{])/gi, "tan")
    .replace(/(?<![A-Za-z\\])(?:[lI1][o0][gq9])(?=\s*[(xπ{])/gi, "log")
    .replace(/(?<![A-Za-z\\])(?:[lI1][nrm])(?=\s*[\d(xπ{])/gi, "ln")
    .replace(/(?<![A-Za-z\\])(?:[s5][q9g][rv][t+])(?=\s*[\d(xπ{])/gi, "\\sqrt")
    .replace(/(?<![a-zA-Z\\])p[1l!](?![a-zA-Z\d])/g, "\\pi")
    .replace(/\\(?:dfrac|tfrac)(?=[^A-Za-z])/g, "\\frac")
    .replace(/\\frac\s*([0-9a-zA-Z])\s*([0-9a-zA-Z])/g, "\\frac{$1}{$2}")
    .replace(/(?:√|\\sqrt)\s*(\([^)]+\)|\d+(?:\.\d+)?|[xy])/g, "\\sqrt{$1}")
    .replace(/([_^])\s*(\d{2,})(?!\d)/g, "$1{$2}");
  if (!/\\begin\b/.test(text)) {
    text = text
      .split(/\r?\n/)
      .map((line) =>
        /^[-_=─━]{2,}$/.test(line.trim())
          ? line
          : line.replace(/([+\-*/^])\1+/g, (match, operator: string) =>
              match === "**" ? "^" : operator,
            ),
      )
      .join("\n");
  }
  if (mode === "function") {
    text = text
      // A name recognized as "Sinx" or "Inx" is a one-argument
      // function. Keep the original variable and its later script layout.
      .replace(
        /(?<![A-Za-z\\])([s5][i1l!][nrm]|[lI1][nrm])(?=\s*[xX(])/gi,
        (name) => (/^[s5]/i.test(name) ? "sin" : "ln"),
      )
      .replace(/(?<![A-Za-z\\])[ABCEXYZ](?![A-Za-z])/g, (variable) =>
        variable.toLowerCase(),
      )
      .replace(
        /(?<![A-Za-z])((?:sin|cos|tan|ln|log|exp))([XYZ])(?![A-Za-z])/g,
        (_, fn: string, variable: string) => fn + variable.toLowerCase(),
      );
  }
  if (mode === "calculation" && !/[\n;&]/.test(text)) {
    text = text
      .replace(/(?<=[\d)])\s*[xX]\s*(?=[\d(\\])/g, "*")
      .replace(/(?<=\d)\s*[，、。]\s*(?=\d)/g, ".")
      .replace(/(?<=\d),(?=\d)/g, (comma) =>
        /[A-Za-z\\]\s*\(/.test(text) ? comma : ".",
      );
    if (/^[0-9OoDQIl|ZzSsBbgq.\s+−\-*/÷×·^()=?~～_—–:]+$/.test(text)) {
      text = text
        .replace(
          /(?<=\d|[OoDQIl|ZzSsBbgq)])\s*[~～_—–]\s*(?=[\dOoDQIl|ZzSsBbgq(])/g,
          "-",
        )
        .replace(
          /(?<=\d|[OoDQIl|ZzSsBbgq)])\s*:\s*(?=[\dOoDQIl|ZzSsBbgq(])/g,
          "/",
        );
    }
    // Numeric-looking tokens only. Preserve variables inside scientific and
    // symbolic expressions and the factorial/absolute-value operators.
    if (
      /^[0-9OoDQIl|ZzSsBbgq.\s+−\-*/÷×·^()=?]+$/.test(text) &&
      (/[+−\-*/÷×·^]/.test(text) || !balance) &&
      !/^\s*\|[^|]+\|[=]?\s*$/.test(text)
    ) {
      text = text.replace(/[OoDQIl|ZzSsBbgq]/g, (symbol) => ocrDigits[symbol]);
    }
  }
  if (
    !balance ||
    !/[([{\])}]/.test(text) ||
    /\\begin\b|\\[lr]vert\b/.test(text)
  ) {
    return text;
  }
  const closing: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const stack: string[] = [];
  let balanced = "";
  for (const char of text.replace(/([=?？]+)\s*$/, "")) {
    if (closing[char]) {
      stack.push(closing[char]);
    } else if (/[)\]}]/.test(char)) {
      const matching = stack.lastIndexOf(char);
      if (matching < 0) {
        continue;
      }
      while (stack.length - 1 > matching) {
        balanced += stack.pop();
      }
      stack.pop();
    }
    balanced += char;
  }
  return (
    balanced + stack.reverse().join("") + (text.match(/[=?？]+$/)?.[0] || "")
  );
};
