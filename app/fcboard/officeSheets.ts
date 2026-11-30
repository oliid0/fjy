import { blobToArrayBuffer } from "@fcboard/fcboard/data/blob";

import { documentBlob } from "./documentReader";
import {
  cellRange,
  columnLetter,
  rangeAddress,
  worksheetLayout,
} from "./officeSheetLayout";

import { worksheetReferences } from "./workbookStructure";

import type { WorkbookSheet } from "./workbookStructure";
import type { CellObject } from "xlsx";
import type { CellStyle } from "x-data-spreadsheet";
import type { DocumentInput } from "./documentInput";
import type { EditableSheetData, WorksheetLayout } from "./officeSheetLayout";
import type { SheetVisuals } from "./officeSheetMedia";

export type OfficeSheet = {
  visuals?: SheetVisuals;
  name: string;
  start: number;
  end: number;
  data: EditableSheetData;
  original?: EditableSheetData;
  protected?: boolean;
  protectionCredentials?: boolean;
  unlocked?: { row: number; column: number }[];
};

export type OfficeCellStyle = CellStyle & {
  locked?: boolean;
  numberFormat?: number;
  numberFormatCode?: string;
  originalFormat?: string;
  format?: string;
};

type NativeRow = {
  row: number;
  height?: number;
  hidden?: boolean;
  cells: { column: number; value: string; formula?: string; style?: number }[];
};

export type NativeSheetPage = WorksheetLayout & { rows: NativeRow[] };

export const sheetRows = (
  name: string,
  start: number,
  end: number,
  rows: NativeRow[],
  styles: OfficeCellStyle[] = [],
  layout: WorksheetLayout = {},
): OfficeSheet => {
  const filterRange = layout.filter?.ref && cellRange(layout.filter.ref);
  const autofilter =
    filterRange && filterRange.start >= start && filterRange.start <= end
      ? {
          ...layout.filter,
          ref: rangeAddress({
            ...filterRange,
            start: filterRange.start - start,
            end: Math.min(filterRange.end, end) - start,
          }),
          filters: layout.filter?.filters || [],
        }
      : undefined;
  return {
    name,
    start,
    end,
    visuals: layout.visuals,
    protected: layout.protected,
    protectionCredentials: layout.protectionCredentials,
    unlocked:
      layout.unlocked?.filter(({ row }) => row >= start && row <= end) ??
      rows.flatMap(({ row, cells }) =>
        cells.flatMap(({ column, style }) =>
          styles[style ?? 0]?.locked === false ? [{ row, column }] : [],
        ),
      ),
    data: worksheetLayout(
      {
        name,
        styles,
        ...(autofilter ? { autofilter } : {}),
        links: Object.fromEntries(
          (layout.links || []).flatMap(({ ref, target, tooltip }) => {
            const range = cellRange(ref);
            if (!range || range.end < start || range.start > end) {
              return [];
            }
            return [[ref, { target, tooltip }]];
          }),
        ),
        cols: Object.fromEntries(
          (layout.columns || []).flatMap(({ first, last, width, hidden }) =>
            Array.from({ length: last - first + 1 }, (_, offset) => [
              first + offset,
              { width, hide: hidden || undefined },
            ]),
          ),
        ),
        freeze: `${columnLetter(layout.freezeColumns || 0)}${
          (layout.freezeRows || 0) + 1
        }`,
        rows: Object.fromEntries(
          rows.map(({ row, cells, height, hidden }) => [
            row - start,
            {
              height,
              hide: hidden || undefined,
              cells: Object.fromEntries(
                cells.map((cell) => [
                  cell.column,
                  {
                    text: cell.formula ? `=${cell.formula}` : cell.value,
                    style: cell.style ?? (styles.length ? 0 : undefined),
                  },
                ]),
              ),
            },
          ]),
        ),
      },
      layout.merges || [],
      layout.rules || [],
      start,
      end,
    ),
  };
};

const markup = (input: string) =>
  new DOMParser().parseFromString(input, "application/xml");
const element = (node: Element | Document, name: string) =>
  Array.from(node.getElementsByTagNameNS("*", name))[0];
const list = (node?: Element) => Array.from(node?.children || []);
const encodedColor = (value?: string | null) => {
  return value && /^(?:[0-9a-f]{2})?[0-9a-f]{6}$/i.test(value)
    ? value.slice(-6)
    : undefined;
};
const borderTypes: Record<string, string> = {
  hair: "dotted",
  dotted: "dotted",
  thin: "thin",
  medium: "medium",
  thick: "thick",
  double: "double",
  dashed: "dashed",
  dashDot: "dashed",
  dashDotDot: "dashed",
  slantDashDot: "dashed",
  mediumDashed: "dashed",
  mediumDashDot: "dashed",
  mediumDashDotDot: "dashed",
};
const nativeFormats: Record<number, string> = {
  2: "number",
  3: "number",
  4: "number",
  9: "percent",
  10: "percent",
  14: "date",
  15: "date",
  16: "date",
  17: "date",
  18: "time",
  19: "time",
  20: "time",
  21: "time",
  22: "datetime",
  37: "number",
  38: "number",
  39: "number",
  40: "number",
  45: "time",
  46: "duration",
  47: "time",
  49: "text",
};

export const workbookFormatCodes: Record<string, number | string> = {
  normal: 0,
  text: 49,
  number: 4,
  percent: 10,
  date: 14,
  time: 21,
  datetime: 22,
  duration: 46,
  rmb: "¥#,##0.00",
  eur: "€#,##0.00",
  usd: "$#,##0.00",
};

export const workbookFormat = (style: OfficeCellStyle) =>
  style.numberFormat !== undefined && style.format === style.originalFormat
    ? style.numberFormatCode || style.numberFormat
    : workbookFormatCodes[style.format || "normal"] || 0;

const customFormat = (code: string) => {
  if (code.includes("%")) {
    return "percent";
  }
  if (/[¥￥]/.test(code)) {
    return "rmb";
  }
  if (code.includes("€")) {
    return "eur";
  }
  if (code.includes("$")) {
    return "usd";
  }
  if (/\[h\]/i.test(code)) {
    return "duration";
  }
  if (/y.*h:mm/i.test(code)) {
    return "datetime";
  }
  if (/h:mm/i.test(code)) {
    return "time";
  }
  if (/[yY]|m\/d|d\/m/.test(code)) {
    return "date";
  }
  if (code.includes("0.0") || code.includes("#,##")) {
    return "number";
  }
};

export const sheetStyles = (
  text: string,
  theme?: string,
): OfficeCellStyle[] => {
  const doc = markup(text);
  const fonts = list(element(doc, "fonts"));
  const fills = list(element(doc, "fills"));
  const borders = list(element(doc, "borders"));
  const indexed = list(element(doc, "indexedColors")).map((item) =>
    encodedColor(item.getAttribute("rgb")),
  );
  const formats = new Map(
    list(element(doc, "numFmts")).map((item) => [
      Number(item.getAttribute("numFmtId")),
      item.getAttribute("formatCode") || "",
    ]),
  );
  const scheme = theme ? element(markup(theme), "clrScheme") : undefined;
  const themeColors = [
    "lt1",
    "dk1",
    "lt2",
    "dk2",
    "accent1",
    "accent2",
    "accent3",
    "accent4",
    "accent5",
    "accent6",
    "hlink",
    "folHlink",
  ].map((name) => {
    const entry = scheme && element(scheme, name)?.firstElementChild;
    return encodedColor(
      entry?.getAttribute("lastClr") || entry?.getAttribute("val"),
    );
  });
  const color = (item?: Element) => {
    if (!item) {
      return;
    }
    const themeIndex = item.getAttribute("theme");
    const colorIndex = item.getAttribute("indexed");
    const value =
      encodedColor(item.getAttribute("rgb")) ||
      (themeIndex !== null ? themeColors[Number(themeIndex)] : undefined) ||
      (colorIndex !== null ? indexed[Number(colorIndex)] : undefined);
    if (!value) {
      return;
    }
    const tint = Number(item.getAttribute("tint"));
    return `#${
      Number.isFinite(tint) && tint !== 0
        ? value
            .match(/../g)!
            .map((pair) => {
              const channel = parseInt(pair, 16);
              return Math.round(
                tint > 0
                  ? channel + (255 - channel) * Math.min(tint, 1)
                  : channel * (1 + Math.max(tint, -1)),
              )
                .toString(16)
                .padStart(2, "0");
            })
            .join("")
        : value
    }`;
  };
  const base = list(element(doc, "cellStyleXfs"));
  return list(element(doc, "cellXfs")).map((style) => {
    const font = fonts[Number(style.getAttribute("fontId"))];
    const fill = fills[Number(style.getAttribute("fillId"))];
    const sourceBorder = borders[Number(style.getAttribute("borderId"))];
    const border = Object.fromEntries(
      ["left", "right", "top", "bottom"].flatMap((edge) => {
        const side = sourceBorder && element(sourceBorder, edge);
        const kind = side?.getAttribute("style");
        return kind && kind !== "none"
          ? [
              [
                edge,
                [
                  borderTypes[kind] || "thin",
                  color(side && element(side, "color")) || "#000000",
                ],
              ],
            ]
          : [];
      }),
    );
    const numberFormat = Number(style.getAttribute("numFmtId"));
    const format = formats.has(numberFormat)
      ? customFormat(formats.get(numberFormat)!)
      : nativeFormats[numberFormat];
    const alignment = element(style, "alignment");
    const align = alignment?.getAttribute("horizontal");
    const valign = alignment?.getAttribute("vertical");
    const foreground = font && color(element(font, "color"));
    const background = fill && color(element(fill, "fgColor"));
    const parentStyle = base[Number(style.getAttribute("xfId"))];
    const protection =
      element(style, "protection") ??
      (parentStyle && element(parentStyle, "protection"));
    return {
      locked: !["0", "false"].includes(
        protection?.getAttribute("locked") || "",
      ),
      ...(foreground ? { color: foreground } : {}),
      ...(background ? { bgcolor: background } : {}),
      ...(Object.keys(border).length ? { border } : {}),
      ...(numberFormat
        ? {
            numberFormat,
            numberFormatCode: formats.get(numberFormat),
            originalFormat: format || "normal",
            format: format || "normal",
          }
        : {}),
      ...(align === "left" || align === "center" || align === "right"
        ? { align }
        : {}),
      ...(valign === "top" || valign === "center" || valign === "bottom"
        ? { valign: valign === "center" ? "middle" : valign }
        : {}),
      textwrap: alignment?.getAttribute("wrapText") === "1",
      font: font
        ? {
            name: element(font, "name")?.getAttribute("val") || "Arial",
            size: Number(element(font, "sz")?.getAttribute("val")) || 11,
            bold: !!element(font, "b"),
            italic: !!element(font, "i"),
          }
        : undefined,
      underline: font ? !!element(font, "u") : undefined,
      strike: font ? !!element(font, "strike") : undefined,
    };
  });
};

const cellValue = (
  old: CellObject | undefined,
  text: string,
): CellObject | undefined => {
  if (!text) {
    return undefined;
  }
  if (
    (old?.f && text === `=${old.f}`) ||
    (old?.v !== undefined && text === String(old.v))
  ) {
    return old;
  }
  if (text.startsWith("=")) {
    return { t: "n", f: text.slice(1) };
  }
  if (
    /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(text) &&
    Number.isFinite(Number(text))
  ) {
    return { t: "n", v: Number(text) };
  }
  return { t: "s", v: text };
};

export type WorkbookExtension = "xls" | "xlsx" | "xlsm" | "ods" | "csv";
export const workbookSaveFormats = ["xlsx", "csv", "xls", "ods"] as const;
export type WorkbookSaveFormat = typeof workbookSaveFormats[number];

export const workbookExtension = (name: string): WorkbookExtension => {
  const ext = name.split(".").at(-1)?.toLowerCase();
  return ext === "xls" || ext === "xlsm" || ext === "ods" || ext === "csv"
    ? ext
    : "xlsx";
};

/** Apply edited visible row ranges to the original workbook only on explicit save. */
const editOriginalWorkbook = async (
  source: DocumentInput,
  edits: OfficeSheet[],
  structure?: WorkbookSheet[],
) => {
  const blob = await documentBlob(source);
  const format = workbookExtension(source.name);
  if (/\.xls[xm]$/i.test(source.name)) {
    const { editedXlsx } = await import("./officeXlsx");
    return editedXlsx(blob, edits, structure);
  }
  const { read, utils, write } = await import("xlsx");
  const buffer = await blob.arrayBuffer();
  const csv =
    format === "csv"
      ? await import("./officeCsv").then(({ readOfficeCsv }) =>
          readOfficeCsv(buffer),
        )
      : undefined;
  const book = csv ? utils.book_new() : read(buffer, { cellStyles: true });
  if (csv) {
    utils.book_append_sheet(book, utils.aoa_to_sheet(csv.rows), "Sheet1");
  }
  const originalNames = [...book.SheetNames];
  if (structure && !csv) {
    const previous = [...book.SheetNames];
    const original = book.Sheets;
    const properties = book.Workbook?.Sheets;
    const names = new Map<string, string | undefined>(
      previous.map((name) => [name.toLowerCase(), undefined]),
    );
    const renamed = new Map<string, number>();
    book.SheetNames = structure.map((entry) => entry.name);
    book.Sheets = Object.fromEntries(
      structure.map((entry, index) => {
        if (entry.source && entry.original) {
          if (entry.name === entry.source) {
            names.delete(entry.source.toLowerCase());
          } else {
            names.set(entry.source.toLowerCase(), entry.name);
          }
          renamed.set(entry.source, index);
        }
        const sheet = entry.source
          ? structuredClone(original[entry.source])
          : utils.aoa_to_sheet([]);
        if (entry.protected === true) {
          sheet["!protect"] ??= {};
        } else if (entry.protected === false && !sheet["!protect"]?.password) {
          delete sheet["!protect"];
        }
        return [entry.name, sheet];
      }),
    );
    if (book.Workbook && properties) {
      book.Workbook.Sheets = structure.map(({ name, source }) => ({
        ...properties[previous.indexOf(source ?? "")],
        name,
      }));
    }
    if (book.Workbook?.Names) {
      book.Workbook.Names = book.Workbook.Names.flatMap((name) => {
        const index =
          name.Sheet === undefined
            ? undefined
            : renamed.get(previous[name.Sheet]);
        if (name.Sheet !== undefined && index === undefined) {
          return [];
        }
        return [
          { ...name, Sheet: index, Ref: worksheetReferences(name.Ref, names) },
        ];
      });
    }
    for (const sheet of Object.values(book.Sheets)) {
      for (const [address, cell] of Object.entries(sheet)) {
        if (!address.startsWith("!") && cell?.f) {
          cell.f = worksheetReferences(cell.f, names);
        }
        if (!address.startsWith("!") && cell?.l?.Target.startsWith("#")) {
          cell.l.Target = `#${worksheetReferences(
            cell.l.Target.slice(1),
            names,
          )}`;
        }
      }
    }
  }
  for (const { name, original, data, start, end } of edits) {
    const sheet = book.Sheets[name];
    if (!sheet) {
      throw new Error(`Missing sheet ${name}`);
    }
    for (const address of Object.keys(sheet)) {
      if (address.startsWith("!")) {
        continue;
      }
      const { r, c } = utils.decode_cell(address);
      if (r >= start && r <= end && !data.rows?.[r - start]?.cells[c]?.text) {
        delete sheet[address];
      }
    }
    const range = utils.decode_range(sheet["!ref"] || "A1:A1");
    for (const [row, value] of Object.entries(data.rows || {})) {
      if (!/^\d+$/.test(row) || !value?.cells) {
        continue;
      }
      for (const [column, cell] of Object.entries(value.cells)) {
        const r = Number(row) + start;
        const c = Number(column);
        const address = utils.encode_cell({ r, c });
        const value = csv
          ? { t: "s" as const, v: cell.text }
          : cellValue(sheet[address], cell.text);
        if (!value) {
          continue;
        }
        sheet[address] = {
          ...value,
          ...(sheet[address]?.l ? { l: sheet[address].l } : {}),
        };
        range.e.r = Math.max(range.e.r, r);
        range.e.c = Math.max(range.e.c, c);
      }
    }
    sheet["!ref"] = utils.encode_range(range);
    const merges = (sheet["!merges"] || []).filter(
      (range) => range.s.r < start || range.e.r > end,
    );
    for (const value of data.merges || []) {
      const merge = utils.decode_range(value);
      merge.s.r += start;
      merge.e.r += start;
      merges.push(merge);
    }
    sheet["!merges"] = merges;
    if (!csv) {
      const rowInfo = (sheet["!rows"] ??= []);
      for (const key of new Set([
        ...Object.keys(data.rows || {}),
        ...Object.keys(original?.rows || {}),
      ])) {
        if (!/^\d+$/.test(key)) {
          continue;
        }
        const local = Number(key);
        const old = original?.rows?.[local];
        const next = data.rows?.[local];
        if (old?.height !== next?.height || !!old?.hide !== !!next?.hide) {
          const row = (rowInfo[local + start] ??= {});
          row.hidden = !!next?.hide;
          row.hpx = next?.height;
          row.hpt =
            next?.height === undefined ? undefined : (next.height * 72) / 96;
        }
      }
      const columnInfo = (sheet["!cols"] ??= []);
      for (const key of new Set([
        ...Object.keys(data.cols || {}),
        ...Object.keys(original?.cols || {}),
      ])) {
        if (!/^\d+$/.test(key) || Number(key) >= 16384) {
          continue;
        }
        const index = Number(key);
        const old = original?.cols?.[index];
        const next = data.cols?.[index];
        if (old?.width !== next?.width || !!old?.hide !== !!next?.hide) {
          const column = (columnInfo[index] ??= {});
          column.hidden = !!next?.hide;
          delete column.width;
          delete column.wch;
          column.wpx = next?.width;
        }
      }
      const before = original?.links || {};
      const after = data.links || {};
      for (const ref of new Set([
        ...Object.keys(before),
        ...Object.keys(after),
      ])) {
        if (JSON.stringify(before[ref]) === JSON.stringify(after[ref])) {
          continue;
        }
        const range = cellRange(ref);
        if (!range) {
          continue;
        }
        const { s, e } = utils.decode_range(ref.replace(/\$/g, ""));
        for (let r = Math.max(s.r, start); r <= Math.min(e.r, end); r++) {
          for (let c = s.c; c <= Math.min(e.c, 16383); c++) {
            const address = utils.encode_cell({ r, c });
            const link = after[ref];
            if (link) {
              const cell = (sheet[address] ??= { t: "s", v: link.target });
              cell.l = { Target: link.target, Tooltip: link.tooltip };
            } else if (sheet[address]) {
              delete sheet[address].l;
            }
          }
        }
      }
    }
  }
  if (csv) {
    const { encodeOfficeCsv } = await import("./officeCsv");
    return encodeOfficeCsv(
      utils.sheet_to_csv(book.Sheets[book.SheetNames[0]], {
        FS: csv.delimiter,
      }),
      csv,
    );
  }
  const output = write(book, {
    bookType: format === "xls" ? "biff8" : format === "ods" ? "ods" : "xlsx",
    type: "array",
  }) as ArrayBuffer;
  if (structure && (format === "xls" || format === "ods")) {
    const { writeLegacyProtection } = await import("./legacySheetProtection");
    return writeLegacyProtection(
      output,
      buffer,
      format,
      structure,
      originalNames,
    );
  }
  return new Blob([output]);
};

export const editedWorkbook = async (
  source: DocumentInput,
  edits: OfficeSheet[],
  structure?: WorkbookSheet[],
  target?: WorkbookSaveFormat,
) => {
  const edited = await editOriginalWorkbook(source, edits, structure);
  if (!target || target === workbookExtension(source.name)) {
    return edited;
  }
  const { read, utils, write } = await import("xlsx");
  const book = read(await blobToArrayBuffer(edited), {
    cellStyles: true,
    raw: true,
  });
  if (target === "csv") {
    return new Blob([utils.sheet_to_csv(book.Sheets[book.SheetNames[0]])], {
      type: "text/csv",
    });
  }
  const bytes = write(book, {
    type: "array",
    bookType: target === "xls" ? "biff8" : target,
  }) as ArrayBuffer;
  return new Blob([bytes]);
};
