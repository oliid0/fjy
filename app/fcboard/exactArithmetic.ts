// Fast worker evaluation is deliberately conservative. Only an exact integer
// result with safe integer intermediates can bypass the symbolic engine.
type Ratio = [number, number];

export const exactIntegerResult = (input: string): string | undefined => {
  if (input.length > 80) {
    return;
  }
  const expression = input.trim().replace(/\s*[=＝]$/, "");
  const root = /^(?:\\sqrt\{(\d{1,8})\}|sqrt\((\d{1,8})\))$/.exec(expression);
  if (root) {
    const value = Math.sqrt(Number(root[1] ?? root[2]));
    return Number.isInteger(value) ? String(value) : undefined;
  }
  if (!/^[\d.+*/^() \t-]+$/.test(expression)) {
    return;
  }
  const tokens = expression.match(/\d+(?:\.\d+)?|[^ \t]/g) || [];
  let cursor = 0;
  const safe = (n: number, d: number): Ratio | undefined =>
    d && Number.isSafeInteger(n) && Number.isSafeInteger(d)
      ? [n, d]
      : undefined;

  const atom = (): Ratio | undefined => {
    const token = tokens[cursor++];
    if (token === "(") {
      const value = sum();
      return tokens[cursor++] === ")" ? value : undefined;
    }
    if (!token || !/^\d{1,8}(?:\.\d{1,6})?$/.test(token)) {
      return;
    }
    const [whole, decimal = ""] = token.split(".");
    const n = Number(whole + decimal);
    const d = 10 ** decimal.length;
    if (tokens[cursor] === "^") {
      cursor++;
      const power = tokens[cursor++];
      if (!power || !/^[1-8]$/.test(power)) {
        return;
      }
      return safe(n ** Number(power), d ** Number(power));
    }
    return [n, d];
  };
  const product = (): Ratio | undefined => {
    let value = atom();
    while (value && (tokens[cursor] === "*" || tokens[cursor] === "/")) {
      const divide = tokens[cursor++] === "/";
      const rhs = atom();
      if (!rhs) {
        return;
      }
      value = divide
        ? safe(value[0] * rhs[1], value[1] * rhs[0])
        : safe(value[0] * rhs[0], value[1] * rhs[1]);
    }
    return value;
  };
  const sum = (): Ratio | undefined => {
    let value = product();
    while (value && (tokens[cursor] === "+" || tokens[cursor] === "-")) {
      const sign = tokens[cursor++] === "+" ? 1 : -1;
      const rhs = product();
      if (!rhs) {
        return;
      }
      const a = value[0] * rhs[1];
      const b = value[1] * rhs[0];
      if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) {
        return;
      }
      value = safe(a + sign * b, value[1] * rhs[1]);
    }
    return value;
  };
  const result = sum();
  if (result && cursor === tokens.length && result[0] % result[1] === 0) {
    return String(result[0] / result[1]);
  }
};
