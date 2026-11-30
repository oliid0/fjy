import type { SheetData } from "x-data-spreadsheet";
import type {
  SheetGraphicRefs,
  SheetPictureAnchor,
  SheetVisuals,
} from "./officeSheetMedia";

export type SheetValidation = {
  refs: string[];
  mode: "cell";
  type: "list" | "number" | "date" | "phone" | "email";
  operator?: string;
  required: boolean;
  value: string | string[];
};

export type SheetLink = { target: string; tooltip?: string };
export type WorksheetFilter = {
  ref?: string;
  filters?: { ci: number; operator: "in" | "all"; value: string[] }[];
  sort?: { ci: number; order: "asc" | "desc" } | null;
};
export type EditableSheetData = SheetData & {
  pictureAnchors?: Record<number, SheetPictureAnchor>;
  rows?: Record<
    number,
    NonNullable<SheetData["rows"]>[number] & { height?: number; hide?: boolean }
  >;
  cols?: NonNullable<SheetData["cols"]> &
    Record<number, { width?: number; hide?: boolean }>;
  validations?: SheetValidation[];
  links?: Record<string, SheetLink>;
  autofilter?: WorksheetFilter;
};
export type WorkbookRule = {
  refs: string;
  type: string;
  operator?: string;
  allowBlank?: boolean;
  first?: string;
  second?: string;
};

const operators = {
  be: "between",
  nbe: "notBetween",
  eq: "equal",
  neq: "notEqual",
  lt: "lessThan",
  lte: "lessThanOrEqual",
  gt: "greaterThan",
  gte: "greaterThanOrEqual",
} as const;

export const excelRuleOperator = (operator?: string) =>
  operators[operator as keyof typeof operators];

export const columnLetter = (column: number) => {
  let label = "";
  for (
    let value = column + 1;
    value > 0;
    value = Math.floor((value - 1) / 26)
  ) {
    label = String.fromCharCode(65 + ((value - 1) % 26)) + label;
  }
  return label;
};

export const cellRange = (ref: string) => {
  const match =
    /^\$?([A-Z]{1,3})\$?([1-9]\d{0,6})(?::\$?([A-Z]{1,3})\$?([1-9]\d{0,6}))?$/i.exec(
      ref,
    );
  if (!match) {
    return;
  }
  const [
    ,
    firstColumn,
    firstRow,
    lastColumn = firstColumn,
    lastRow = firstRow,
  ] = match;
  const start = Number(firstRow) - 1;
  const end = Number(lastRow) - 1;
  if (end < start || end >= 1048576) {
    return;
  }
  return { firstColumn, lastColumn, start, end };
};

export const rangeAddress = ({
  firstColumn,
  lastColumn,
  start,
  end,
}: NonNullable<ReturnType<typeof cellRange>>) => {
  const first = `${firstColumn.toUpperCase()}${start + 1}`;
  const last = `${lastColumn.toUpperCase()}${end + 1}`;
  return first === last ? first : `${first}:${last}`;
};

export const localMerges = (merges: string[], start: number, end: number) =>
  merges.flatMap((value) => {
    const range = cellRange(value);
    return range && range.start >= start && range.end <= end
      ? [
          rangeAddress({
            ...range,
            start: range.start - start,
            end: range.end - start,
          }),
        ]
      : [];
  });

const toDate = (value = "") => {
  const serial = Number(value);
  const date = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
  return value && Number.isFinite(date.getTime())
    ? date.toISOString().slice(0, 10)
    : value;
};

export const workbookRule = (
  raw: WorkbookRule,
  start: number,
  end: number,
): SheetValidation | undefined => {
  const type =
    raw.type === "whole" || raw.type === "decimal" ? "number" : raw.type;
  if (type !== "number" && type !== "date" && type !== "list") {
    return;
  }
  if (type === "list" && !/^".*"$/s.test(raw.first || "")) {
    return;
  }
  if (type !== "list" && !Number.isFinite(Number(raw.first))) {
    return;
  }
  const refs = raw.refs.split(/\s+/).flatMap((reference) => {
    const range = cellRange(reference);
    return range && range.start <= end && range.end >= start
      ? [
          rangeAddress({
            ...range,
            start: Math.max(start, range.start) - start,
            end: Math.min(end, range.end) - start,
          }),
        ]
      : [];
  });
  if (!refs.length) {
    return;
  }
  const operator = Object.keys(operators).find(
    (key) => excelRuleOperator(key) === (raw.operator || "between"),
  );
  const convert = type === "date" ? toDate : (value = "") => value;
  return {
    refs,
    mode: "cell",
    type,
    required: !raw.allowBlank,
    operator: type === "list" ? undefined : operator,
    value:
      type === "list"
        ? (raw.first || "").slice(1, -1)
        : operator === "be" || operator === "nbe"
        ? [convert(raw.first), convert(raw.second)]
        : convert(raw.first),
  };
};

export const worksheetLayout = (
  data: EditableSheetData,
  merges: string[],
  rules: WorkbookRule[],
  start: number,
  end: number,
) => ({
  ...data,
  merges: localMerges(merges, start, end),
  validations: rules.flatMap((rule) => {
    const item = workbookRule(rule, start, end);
    return item ? [item] : [];
  }),
});

export type WorksheetLayout = {
  graphics?: SheetGraphicRefs;
  visuals?: SheetVisuals;
  protected?: boolean;
  protectionCredentials?: boolean;
  unlocked?: { row: number; column: number }[];
  columns?: { first: number; last: number; width?: number; hidden?: boolean }[];
  freezeRows?: number;
  freezeColumns?: number;
  merges?: string[];
  rules?: WorkbookRule[];
  links?: (SheetLink & { ref: string })[];
  filter?: WorksheetFilter;
};
