import type { Visualization } from "./visualizationRuntime";

export const validateVisualization = (value: unknown): Visualization => {
  const input = value as Partial<Visualization> | null;
  if (
    !input ||
    !["vega", "vega-lite"].includes(input.mode || "") ||
    !input.spec ||
    Array.isArray(input.spec) ||
    typeof input.spec !== "object"
  ) {
    throw new Error("Invalid visualization specification");
  }
  let nodes = 0;
  let generatedRows = 0;
  const sequence = (value: unknown) => {
    const input = value as {
      start?: number;
      stop?: number;
      step?: number;
    } | null;
    const start = input?.start ?? 0;
    const stop = input?.stop;
    const step = input?.step ?? 1;
    const count =
      typeof stop === "number" ? Math.ceil((stop - start) / step) : NaN;
    if (
      ![start, stop, step, count].every(
        (number) => typeof number === "number" && Number.isFinite(number),
      ) ||
      !step ||
      count < 1 ||
      count > 2000 ||
      (generatedRows += count) > 5000
    ) {
      throw new Error(
        "A visualization sequence needs finite numeric bounds and at most 2000 rows",
      );
    }
  };
  const walk = (item: unknown, depth = 0) => {
    if (++nodes > 30000 || depth > 32) {
      throw new Error("The visualization is too large");
    }
    if (typeof item === "number" && !Number.isFinite(item)) {
      throw new Error("Invalid visualization number");
    }
    if (item && typeof item === "object") {
      if (Array.isArray(item) && item.length > 5000) {
        throw new Error("Too many visualization data rows");
      }
      if ((item as { type?: unknown }).type === "sequence") {
        sequence(item);
      }
      for (const [key, child] of Object.entries(item)) {
        if (
          ["url", "href", "__proto__", "prototype", "constructor"].includes(key)
        ) {
          throw new Error("Visualizations must use inline data");
        }
        if (key === "sequence") {
          sequence(child);
        }
        if (
          key === "type" &&
          ["force", "cross", "timer"].includes(String(child))
        ) {
          throw new Error("Unbounded visualization transform");
        }
        if (
          (key === "events" || key === "type") &&
          typeof child === "string" &&
          /\btimer\b/.test(child)
        ) {
          throw new Error("Timer-driven visualization is not supported");
        }
        walk(child, depth + 1);
      }
    } else if (
      !["string", "number", "boolean"].includes(typeof item) &&
      item !== null
    ) {
      throw new Error("Visualizations must contain JSON data");
    }
  };
  walk(input.spec);
  const json = JSON.stringify(input.spec);
  if (json.length > 200000) {
    throw new Error("The visualization is too large");
  }
  return { mode: input.mode as Visualization["mode"], spec: JSON.parse(json) };
};
