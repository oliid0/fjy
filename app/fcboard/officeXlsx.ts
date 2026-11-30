import JSZip from "jszip";
import { utils } from "xlsx";

import { worksheetReferences } from "./workbookStructure";
import { sheetStyles, workbookFormat } from "./officeSheets";
import {
  readSheetVisuals,
  resolveSheetPart,
  sheetDrawingPart,
  sheetGraphicRefs,
  sheetRelatedPart,
  writeSheetAnchor,
} from "./officeSheetMedia";

import {
  cellRange,
  excelRuleOperator,
  rangeAddress,
  workbookRule,
} from "./officeSheetLayout";

import type { WorkbookSheet } from "./workbookStructure";

import type {
  EditableSheetData,
  WorkbookRule,
  WorksheetFilter,
  WorksheetLayout,
} from "./officeSheetLayout";

import type { OfficeCellStyle, OfficeSheet } from "./officeSheets";
import type { SheetVisuals } from "./officeSheetMedia";

type Style = OfficeCellStyle & {
  font?: { name?: string; size?: number; bold?: boolean; italic?: boolean };
  underline?: boolean;
  strike?: boolean;
};
const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const xml = (value: string) =>
  new DOMParser().parseFromString(value, "application/xml");
const list = (part: Document | Element, name: string) =>
  Array.from(part.getElementsByTagNameNS("*", name));
const part = async (zip: JSZip, name: string) => {
  const value = await zip.file(name)?.async("string");
  if (!value) {
    throw new Error(`Missing workbook part ${name}`);
  }
  return xml(value);
};
const write = (zip: JSZip, path: string, doc: Document) =>
  zip.file(path, new XMLSerializer().serializeToString(doc));
const node = (
  doc: Document,
  name: string,
  attributes: Record<string, string | number> = {},
) => {
  const item = doc.createElementNS(ns, name);
  for (const [key, value] of Object.entries(attributes)) {
    item.setAttribute(key, String(value));
  }
  return item;
};
const worksheetPaths = (book: Document, relationships: Document) => {
  const relations = new Map(
    list(relationships, "Relationship").map((relation) => [
      relation.getAttribute("Id"),
      relation,
    ]),
  );
  return new Map(
    list(book, "sheet").flatMap((sheet) => {
      const name = sheet.getAttribute("name");
      const relation = relations.get(sheet.getAttribute("r:id"));
      const target = relation?.getAttribute("Target");
      if (
        !name ||
        !target ||
        relation?.getAttribute("TargetMode") === "External" ||
        !relation?.getAttribute("Type")?.endsWith("/worksheet")
      ) {
        return [];
      }
      const path = decodeURIComponent(
        new URL(target, "https://sheet.local/xl/workbook.xml").pathname,
      ).slice(1);
      return [[name, path]];
    }),
  );
};

const readRule = (rule: Element): WorkbookRule => ({
  refs: rule.getAttribute("sqref") || "",
  type: rule.getAttribute("type") || "",
  operator: rule.getAttribute("operator") || undefined,
  allowBlank: ["1", "true"].includes(rule.getAttribute("allowBlank") || ""),
  first: list(rule, "formula1")[0]?.textContent || undefined,
  second: list(rule, "formula2")[0]?.textContent || undefined,
});

const readFilter = (doc: Document): WorksheetFilter | undefined => {
  const auto = list(doc, "autoFilter")[0];
  const ref = auto?.getAttribute("ref");
  if (!ref || !cellRange(ref)) {
    return;
  }
  const { s } = utils.decode_range(ref.replace(/\$/g, ""));
  const filters = list(auto, "filterColumn").flatMap((column) => {
    const options = list(column, "filters")[0];
    const offset = Number(column.getAttribute("colId"));
    if (!options || !Number.isInteger(offset) || offset < 0) {
      return [];
    }
    const value = list(options, "filter").map(
      (item) => item.getAttribute("val") || "",
    );
    if (["1", "true"].includes(options.getAttribute("blank") || "")) {
      value.push("");
    }
    return [{ ci: s.c + offset, operator: "in" as const, value }];
  });
  const condition = list(auto, "sortCondition")[0];
  const address = condition?.getAttribute("ref");
  return {
    ref,
    filters,
    sort:
      address && cellRange(address)
        ? {
            ci: utils.decode_range(address.replace(/\$/g, "")).s.c,
            order: ["1", "true"].includes(
              condition.getAttribute("descending") || "",
            )
              ? "desc"
              : "asc",
          }
        : undefined,
  };
};

export const openXlsxLayouts = async (source: ArrayBuffer) => {
  const zip = await JSZip.loadAsync(source);
  const paths = worksheetPaths(
    await part(zip, "xl/workbook.xml"),
    await part(zip, "xl/_rels/workbook.xml.rels"),
  );
  const [stylePart, theme] = await Promise.all([
    zip.file("xl/styles.xml")?.async("string"),
    zip.file("xl/theme/theme1.xml")?.async("string"),
  ]);
  const styles = stylePart ? sheetStyles(stylePart, theme) : [];
  const layouts = new Map<
    string,
    Promise<
      WorksheetLayout & {
        styles: OfficeCellStyle[];
        styleIndices: Map<string, number>;
        readVisuals: (
          start: number,
          end: number,
        ) => Promise<SheetVisuals | undefined>;
      }
    >
  >();
  return (name: string) => {
    const path = paths.get(name);
    if (!path) {
      return undefined;
    }
    if (!layouts.has(path)) {
      layouts.set(
        path,
        part(zip, path).then(async (doc) => {
          const protection = list(doc, "sheetProtection")[0];
          const rels = await zip.file(sheetRelatedPart(path))?.async("string");
          const graphics = sheetGraphicRefs(doc, path);
          const targets = new Map(
            rels
              ? list(xml(rels), "Relationship").map((entry) => [
                  entry.getAttribute("Id"),
                  entry.getAttribute("Target"),
                ])
              : [],
          );
          const styleIndices = new Map(
            list(doc, "c").flatMap((cell) => {
              const address = cell.getAttribute("r");
              const index = cell.getAttribute("s");
              if (!address || index === null) {
                return [];
              }
              const { r, c } = utils.decode_cell(address);
              return [[`${r}:${c}`, Number(index)]] as const;
            }),
          );
          const pane = list(doc, "pane").find(
            (entry) =>
              entry.getAttribute("state") === "frozen" ||
              entry.getAttribute("state") === "frozenSplit",
          );
          return {
            styles,
            styleIndices,
            readVisuals: (start, end) =>
              readSheetVisuals(
                graphics,
                start,
                end,
                async (name) => zip.file(name)?.async("string"),
                async (name, type) => {
                  const bytes = await zip.file(name)?.async("base64");
                  return bytes ? `data:${type};base64,${bytes}` : undefined;
                },
              ),
            rules: list(doc, "dataValidation").map(readRule),
            filter: readFilter(doc),
            freezeColumns: Number(pane?.getAttribute("xSplit")) || 0,
            freezeRows: Number(pane?.getAttribute("ySplit")) || 0,
            links: list(doc, "hyperlink").flatMap((entry) => {
              const ref = entry.getAttribute("ref");
              const location = entry.getAttribute("location");
              const destination = targets.get(entry.getAttribute("r:id"));
              const target = `${destination || ""}${
                location ? `#${location}` : ""
              }`;
              return ref && target
                ? [
                    {
                      ref,
                      target,
                      tooltip: entry.getAttribute("tooltip") || undefined,
                    },
                  ]
                : [];
            }),
            protected:
              !!protection &&
              !["0", "false"].includes(protection.getAttribute("sheet") || ""),
            protectionCredentials:
              !!protection && protectionCredentials(protection),
            unlocked: list(doc, "c").flatMap((cell) => {
              const address = cell.getAttribute("r");
              if (
                !address ||
                styles[Number(cell.getAttribute("s"))]?.locked !== false
              ) {
                return [];
              }
              const { c, r } = utils.decode_cell(address);
              return [{ row: r, column: c }];
            }),
          };
        }),
      );
    }
    return layouts.get(path);
  };
};

const worksheetTail = new Set([
  "hyperlinks",
  "printOptions",
  "pageMargins",
  "pageSetup",
  "headerFooter",
  "rowBreaks",
  "colBreaks",
  "customProperties",
  "cellWatches",
  "ignoredErrors",
  "smartTags",
  "drawing",
  "legacyDrawing",
  "legacyDrawingHF",
  "picture",
  "oleObjects",
  "controls",
  "webPublishItems",
  "tableParts",
  "extLst",
]);

const updateAutoFilter = (doc: Document, edit: OfficeSheet) => {
  const before = edit.original?.autofilter;
  const after = edit.data.autofilter;
  if (JSON.stringify(before || {}) === JSON.stringify(after || {})) {
    return;
  }
  const existing = list(doc, "autoFilter")[0];
  const current = after?.ref && cellRange(after.ref);
  if (!current) {
    if (before?.ref) {
      existing?.remove();
    }
    return;
  }
  const unchangedRange = existing && before?.ref === after?.ref;
  const first = unchangedRange ? existing.getAttribute("ref") || "" : "";
  const ref =
    first ||
    rangeAddress({
      ...current,
      start: current.start + edit.start,
      end: current.end + edit.start,
    });
  const range = utils.decode_range(ref.replace(/\$/g, ""));
  const auto = unchangedRange ? existing : node(doc, "autoFilter", { ref });
  const root = doc.documentElement;
  if (!unchangedRange) {
    if (existing) {
      existing.replaceWith(auto);
    } else {
      const following = Array.from(root.children).find(
        (item) =>
          worksheetTail.has(item.localName) ||
          [
            "sortState",
            "dataConsolidate",
            "customSheetViews",
            "mergeCells",
            "phoneticPr",
            "conditionalFormatting",
            "dataValidations",
          ].includes(item.localName),
      );
      root.insertBefore(auto, following || null);
    }
  }
  const prior = new Map(
    (unchangedRange ? before?.filters || [] : []).map((item) => [
      item.ci,
      item,
    ]),
  );
  const filters = new Map(
    (after?.filters || []).map((item) => [item.ci, item]),
  );
  for (const ci of new Set([...prior.keys(), ...filters.keys()])) {
    const filter = filters.get(ci);
    if (
      JSON.stringify(prior.get(ci)) === JSON.stringify(filter) ||
      ci < range.s.c ||
      ci > range.e.c
    ) {
      continue;
    }
    const offset = ci - range.s.c;
    list(auto, "filterColumn")
      .find((item) => Number(item.getAttribute("colId")) === offset)
      ?.remove();
    if (filter?.operator === "in") {
      const column = node(doc, "filterColumn", { colId: offset });
      const values = node(
        doc,
        "filters",
        filter.value.includes("") ? { blank: 1 } : {},
      );
      values.append(
        ...filter.value
          .filter(Boolean)
          .map((val) => node(doc, "filter", { val })),
      );
      column.append(values);
      auto.insertBefore(column, list(auto, "sortState")[0] || null);
    }
  }
  if (
    !unchangedRange ||
    JSON.stringify(before?.sort || null) !== JSON.stringify(after?.sort || null)
  ) {
    list(auto, "sortState")[0]?.remove();
    const sort = after?.sort;
    if (
      sort &&
      range.e.r > range.s.r &&
      sort.ci >= range.s.c &&
      sort.ci <= range.e.c
    ) {
      const state = node(doc, "sortState", { ref });
      const column = utils.encode_range({
        s: { c: sort.ci, r: range.s.r + 1 },
        e: { c: sort.ci, r: range.e.r },
      });
      state.append(
        node(doc, "sortCondition", {
          ref: column,
          descending: sort.order === "desc" ? 1 : 0,
        }),
      );
      auto.append(state);
    }
  }
};

const updateSheetView = (doc: Document, edit: OfficeSheet) => {
  const { data, original, start } = edit;
  if (!original) {
    return;
  }
  if (data.freeze !== original.freeze) {
    const next = cellRange(data.freeze || "A1");
    if (next) {
      const root = doc.documentElement;
      let views = list(root, "sheetViews")[0];
      if (!views) {
        views = node(doc, "sheetViews");
        const preceding =
          list(root, "dimension")[0] || list(root, "sheetPr")[0];
        if (preceding) {
          preceding.after(views);
        } else {
          root.prepend(views);
        }
      }
      let view = list(views, "sheetView")[0];
      if (!view) {
        view = node(doc, "sheetView", { workbookViewId: 0 });
        views.append(view);
      }
      list(view, "pane")[0]?.remove();
      const x = utils.decode_col(next.firstColumn.toUpperCase());
      const y = next.start ? start + next.start : 0;
      if (x || y) {
        view.prepend(
          node(doc, "pane", {
            ...(x ? { xSplit: x } : {}),
            ...(y ? { ySplit: y } : {}),
            topLeftCell: utils.encode_cell({ r: y, c: x }),
            activePane: x && y ? "bottomRight" : x ? "topRight" : "bottomLeft",
            state: "frozen",
          }),
        );
      }
    }
  }
  const changes = [
    ...new Set([
      ...Object.keys(original.cols || {}),
      ...Object.keys(data.cols || {}),
    ]),
  ]
    .filter((key) => /^\d+$/.test(key) && Number(key) < 16384)
    .map(Number)
    .filter((index) => {
      const before = original.cols?.[index];
      const after = data.cols?.[index];
      return before?.width !== after?.width || !!before?.hide !== !!after?.hide;
    });
  if (!changes.length) {
    return;
  }
  let cols = list(doc, "cols")[0];
  if (!cols) {
    cols = node(doc, "cols");
    list(doc, "sheetData")[0].before(cols);
  }
  for (const index of changes) {
    const position = index + 1;
    const source = Array.from(cols.children).find(
      (item) =>
        Number(item.getAttribute("min")) <= position &&
        Number(item.getAttribute("max")) >= position,
    );
    const column = source ? (source.cloneNode() as Element) : node(doc, "col");
    const after = data.cols?.[index];
    column.setAttribute("min", String(position));
    column.setAttribute("max", String(position));
    if (after?.width) {
      column.setAttribute("width", String(Math.max(0, (after.width - 5) / 7)));
      column.setAttribute("customWidth", "1");
    } else {
      column.removeAttribute("width");
      column.removeAttribute("customWidth");
    }
    if (after?.hide) {
      column.setAttribute("hidden", "1");
    } else {
      column.removeAttribute("hidden");
    }
    if (source) {
      const first = Number(source.getAttribute("min"));
      const last = Number(source.getAttribute("max"));
      if (first < position) {
        const left = source.cloneNode() as Element;
        left.setAttribute("max", String(position - 1));
        source.before(left);
      }
      if (last > position) {
        const right = source.cloneNode() as Element;
        right.setAttribute("min", String(position + 1));
        source.after(right);
      }
      source.replaceWith(column);
    } else {
      const following = Array.from(cols.children).find(
        (item) => Number(item.getAttribute("min")) > position,
      );
      cols.insertBefore(column, following || null);
    }
  }
};

const updateRules = (
  doc: Document,
  current: EditableSheetData,
  original: EditableSheetData,
  start: number,
  end: number,
) => {
  const rules = current.validations || [];
  if (JSON.stringify(rules) === JSON.stringify(original.validations || [])) {
    return;
  }
  const sheet = doc.documentElement;
  let container = list(doc, "dataValidations")[0];
  if (!container) {
    container = node(doc, "dataValidations");
    sheet.insertBefore(
      container,
      Array.from(sheet.children).find((child) =>
        worksheetTail.has(child.localName),
      ) || null,
    );
  }
  const retained = new Set<string>();
  const desired = new Set(rules.map((rule) => JSON.stringify(rule)));
  for (const entry of Array.from(container.children)) {
    const raw = readRule(entry);
    const local = workbookRule(raw, start, end);
    if (!local) {
      continue;
    }
    const key = JSON.stringify(local);
    if (desired.has(key)) {
      retained.add(key);
      continue;
    }
    const remaining = raw.refs.split(/\s+/).flatMap((ref) => {
      const range = cellRange(ref);
      if (!range || range.end < start || range.start > end) {
        return [ref];
      }
      return [
        ...(range.start < start
          ? [rangeAddress({ ...range, end: start - 1 })]
          : []),
        ...(range.end > end
          ? [rangeAddress({ ...range, start: end + 1 })]
          : []),
      ];
    });
    if (remaining.length) {
      entry.setAttribute("sqref", remaining.join(" "));
    } else {
      entry.remove();
    }
  }
  for (const rule of rules) {
    if (retained.has(JSON.stringify(rule))) {
      continue;
    }
    for (const ref of rule.refs) {
      const range = cellRange(ref);
      if (!range) {
        continue;
      }
      const address = rangeAddress({
        ...range,
        start: range.start + start,
        end: range.end + start,
      });
      const anchor = address.split(":")[0];
      const type =
        rule.type === "number"
          ? "decimal"
          : rule.type === "email" || rule.type === "phone"
          ? "custom"
          : rule.type;
      const entry = node(doc, "dataValidation", {
        sqref: address,
        type,
        allowBlank: rule.required ? 0 : 1,
        showErrorMessage: 1,
      });
      const operator = excelRuleOperator(rule.operator);
      if (operator) {
        entry.setAttribute("operator", operator);
      }
      let values = Array.isArray(rule.value) ? rule.value : [rule.value];
      if (rule.type === "list") {
        values = [`"${values[0].replace(/"/g, '""')}"`];
      }
      if (rule.type === "date") {
        values = values.map((value) => {
          const time = Date.parse(value);
          return Number.isFinite(time)
            ? String((time - Date.UTC(1899, 11, 30)) / 86400000)
            : value;
        });
      }
      if (rule.type === "phone") {
        values = [
          `AND(LEN(${anchor})=11,ISNUMBER(--${anchor}),--LEFT(${anchor},1)>=1)`,
        ];
      }
      if (rule.type === "email") {
        values = [
          `AND(NOT(ISERROR(FIND("@",${anchor}))),NOT(ISERROR(FIND(".",${anchor},FIND("@",${anchor})+1))),LEN(${anchor})>=5)`,
        ];
      }
      values.forEach((value, index) => {
        const formula = node(doc, `formula${index + 1}`);
        formula.textContent = value;
        entry.append(formula);
      });
      container.append(entry);
    }
  }
  if (container.children.length) {
    container.setAttribute("count", String(container.children.length));
  } else {
    container.remove();
  }
};

const rgb = (value?: string) =>
  /^#[\da-f]{6}$/i.test(value || "")
    ? `FF${value!.slice(1).toUpperCase()}`
    : undefined;
const add = (group: Element, item: Element) => {
  const index = group.children.length;
  group.append(item);
  group.setAttribute("count", String(group.children.length));
  return index;
};

const styleWriter = (doc: Document) => {
  const fonts = list(doc, "fonts")[0];
  const fills = list(doc, "fills")[0];
  const borders = list(doc, "borders")[0];
  const formats = list(doc, "cellXfs")[0];
  let customFormats = list(doc, "numFmts")[0];
  const idForFormat = (style: Style) => {
    if (
      style.numberFormat !== undefined &&
      style.originalFormat === style.format
    ) {
      return style.numberFormat;
    }
    const value = workbookFormat(style);
    if (typeof value === "number") {
      return value;
    }
    if (!customFormats) {
      customFormats = node(doc, "numFmts");
      doc.documentElement.prepend(customFormats);
    }
    const entries = list(customFormats, "numFmt");
    const stored = entries.find(
      (item) => item.getAttribute("formatCode") === value,
    );
    if (stored) {
      return Number(stored.getAttribute("numFmtId"));
    }
    const id =
      1 +
      Math.max(
        163,
        ...entries.map((item) => Number(item.getAttribute("numFmtId")) || 0),
      );
    add(
      customFormats,
      node(doc, "numFmt", { numFmtId: id, formatCode: value }),
    );
    return id;
  };
  const cache = new Map<string, number>();
  return (style?: Style) => {
    if (!style || !fonts || !fills || !formats) {
      return undefined;
    }
    const key = JSON.stringify(style);
    const existing = cache.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const font = node(doc, "font");
    if (style.font?.bold) {
      font.append(node(doc, "b"));
    }
    if (style.font?.italic) {
      font.append(node(doc, "i"));
    }
    if (style.underline) {
      font.append(node(doc, "u"));
    }
    if (style.strike) {
      font.append(node(doc, "strike"));
    }
    font.append(node(doc, "sz", { val: style.font?.size || 11 }));
    const text = rgb(style.color);
    if (text) {
      font.append(node(doc, "color", { rgb: text }));
    }
    font.append(node(doc, "name", { val: style.font?.name || "Arial" }));
    const fill = node(doc, "fill");
    const background = rgb(style.bgcolor);
    const pattern = node(doc, "patternFill", {
      patternType: background ? "solid" : "none",
    });
    if (background) {
      pattern.append(
        node(doc, "fgColor", { rgb: background }),
        node(doc, "bgColor", { indexed: 64 }),
      );
    }
    fill.append(pattern);
    let borderId = 0;
    if (style.border && borders) {
      const border = node(doc, "border");
      for (const edge of ["left", "right", "top", "bottom"] as const) {
        const [weight, color] = style.border[edge] || [];
        const kind = [
          "thin",
          "medium",
          "thick",
          "dashed",
          "dotted",
          "double",
        ].includes(weight)
          ? weight
          : "thin";
        const side = node(doc, edge, weight ? { style: kind } : {});
        const value = rgb(color);
        if (value) {
          side.append(node(doc, "color", { rgb: value }));
        }
        border.append(side);
      }
      border.append(node(doc, "diagonal"));
      borderId = add(borders, border);
    }
    const format = node(doc, "xf", {
      numFmtId: idForFormat(style),
      fontId: add(fonts, font),
      fillId: add(fills, fill),
      borderId,
      xfId: 0,
      applyFont: 1,
      applyFill: 1,
      applyBorder: 1,
      applyAlignment: 1,
      applyNumberFormat: 1,
      ...(style.locked === false ? { applyProtection: 1 } : {}),
    });
    format.append(
      node(doc, "alignment", {
        horizontal: style.align || "general",
        vertical:
          style.valign === "middle" ? "center" : style.valign || "bottom",
        wrapText: style.textwrap ? 1 : 0,
      }),
    );
    if (style.locked === false) {
      format.append(node(doc, "protection", { locked: 0 }));
    }
    const index = add(formats, format);
    cache.set(key, index);
    return index;
  };
};

const valueOf = (doc: Document, cell: Element, text: string) => {
  cell.replaceChildren();
  cell.removeAttribute("t");
  if (text.startsWith("=") && text.length > 1) {
    const formula = node(doc, "f");
    formula.textContent = text.slice(1);
    cell.append(formula);
  } else if (
    text === "TRUE" ||
    text === "FALSE" ||
    (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(text) &&
      Number.isFinite(Number(text)))
  ) {
    const value = node(doc, "v");
    if (text === "TRUE" || text === "FALSE") {
      cell.setAttribute("t", "b");
      value.textContent = text === "TRUE" ? "1" : "0";
    } else {
      value.textContent = text;
    }
    cell.append(value);
  } else if (text) {
    cell.setAttribute("t", "inlineStr");
    const value = node(doc, "t");
    value.setAttributeNS(
      "http://www.w3.org/XML/1998/namespace",
      "xml:space",
      "preserve",
    );
    value.textContent = text;
    const inline = node(doc, "is");
    inline.append(value);
    cell.append(inline);
  }
};

const updateSheet = (
  doc: Document,
  { data, original, start, end }: OfficeSheet,
  applyStyle: (style: Style | undefined) => number | undefined,
) => {
  if (!original) {
    return;
  }
  const body = list(doc, "sheetData")[0];
  if (!body) {
    throw new Error("Missing worksheet data");
  }
  const rows = new Map(
    Array.from(body.children, (row) => [
      Number(row.getAttribute("r")) - 1,
      row,
    ]),
  );
  const dimension = list(doc, "dimension")[0];
  const range = utils.decode_range(dimension?.getAttribute("ref") || "A1");
  const positions = new Set([
    ...Object.keys(original.rows || {}),
    ...Object.keys(data.rows || {}),
  ]);
  for (const index of positions) {
    if (!/^\d+$/.test(index)) {
      continue;
    }
    const relative = Number(index);
    const rowIndex = relative + start;
    const previous = original.rows?.[relative]?.cells || {};
    const current = data.rows?.[relative]?.cells || {};
    let row = rows.get(rowIndex);
    const ensureRow = () => {
      if (!row) {
        row = node(doc, "row", { r: rowIndex + 1 });
        const following = Array.from(body.children).find(
          (item) => Number(item.getAttribute("r")) > rowIndex + 1,
        );
        body.insertBefore(row, following || null);
        rows.set(rowIndex, row);
      }
      return row;
    };
    const metrics = data.rows?.[relative];
    const oldMetrics = original.rows?.[relative];
    if (metrics?.height !== oldMetrics?.height) {
      if (metrics?.height) {
        const target = ensureRow();
        target.setAttribute("ht", String((metrics.height * 72) / 96));
        target.setAttribute("customHeight", "1");
      } else {
        row?.removeAttribute("ht");
        row?.removeAttribute("customHeight");
      }
    }
    if (!!metrics?.hide !== !!oldMetrics?.hide) {
      if (metrics?.hide) {
        ensureRow().setAttribute("hidden", "1");
      } else {
        row?.removeAttribute("hidden");
      }
    }
    const cells = new Map(
      Array.from(row?.children || [], (cell) => [cell.getAttribute("r"), cell]),
    );
    for (const column of new Set([
      ...Object.keys(previous),
      ...Object.keys(current),
    ])) {
      const col = Number(column);
      const before = previous[col];
      const after = current[col];
      const format =
        after?.style === undefined ? undefined : data.styles?.[after.style];
      const oldFormat =
        before?.style === undefined
          ? undefined
          : original.styles?.[before.style];
      const styleChanged = JSON.stringify(oldFormat) !== JSON.stringify(format);
      if (before?.text === after?.text && !styleChanged) {
        continue;
      }
      const address = utils.encode_cell({ r: rowIndex, c: col });
      let cell = cells.get(address);
      if (!after?.text && !format) {
        cell?.remove();
        continue;
      }
      const target = ensureRow();
      if (!cell) {
        cell = node(doc, "c", { r: address });
        const following = Array.from(target.children).find(
          (item) => utils.decode_cell(item.getAttribute("r") || "A1").c > col,
        );
        target.insertBefore(cell, following || null);
      }
      if (before?.text !== after?.text) {
        valueOf(doc, cell, after?.text || "");
      }
      if (styleChanged) {
        const formatIndex = applyStyle(format);
        if (formatIndex === undefined) {
          cell.removeAttribute("s");
        } else {
          cell.setAttribute("s", String(formatIndex));
        }
      }
      range.s.r = Math.min(range.s.r, rowIndex);
      range.e.r = Math.max(range.e.r, rowIndex);
      range.s.c = Math.min(range.s.c, col);
      range.e.c = Math.max(range.e.c, col);
    }
  }
  dimension?.setAttribute("ref", utils.encode_range(range));
  updateRules(doc, data, original, start, end);
  if (JSON.stringify(data.merges) === JSON.stringify(original.merges)) {
    return;
  }
  let ranges = list(doc, "mergeCells")[0];
  if (!ranges) {
    ranges = node(doc, "mergeCells");
    body.after(ranges);
  }
  if (original.merges) {
    for (const value of Array.from(ranges.children)) {
      const range = utils.decode_range(value.getAttribute("ref") || "A1");
      if (range.s.r >= start && range.e.r <= end) {
        value.remove();
      }
    }
  }
  for (const value of data.merges || []) {
    const range = utils.decode_range(value);
    range.s.r += start;
    range.e.r += start;
    const reference = utils.encode_range(range);
    if (
      !Array.from(ranges.children).some(
        (item) => item.getAttribute("ref") === reference,
      )
    ) {
      ranges.append(node(doc, "mergeCell", { ref: reference }));
    }
  }
  if (ranges.children.length) {
    ranges.setAttribute("count", String(ranges.children.length));
  } else {
    ranges.remove();
  }
};

const worksheetRelationship =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet";
const worksheetContentType =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const relationshipNs =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packageRelationshipNs =
  "http://schemas.openxmlformats.org/package/2006/relationships";

const updateLinks = async (
  zip: JSZip,
  path: string,
  doc: Document,
  edit: OfficeSheet,
) => {
  const before = edit.original?.links || {};
  const after = edit.data.links || {};
  const refs = [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].filter((ref) => JSON.stringify(before[ref]) !== JSON.stringify(after[ref]));
  if (!refs.length) {
    return;
  }
  const links = list(doc, "hyperlinks")[0] || node(doc, "hyperlinks");
  const relPath = sheetRelatedPart(path);
  const relations = xml(
    (await zip.file(relPath)?.async("string")) ||
      `<Relationships xmlns="${packageRelationshipNs}"/>`,
  );
  const relationRoot = relations.documentElement;
  const ids = new Set(
    Array.from(relationRoot.children, (item) => item.getAttribute("Id")),
  );
  const removed = new Set<string>();
  let next = 0;
  for (const ref of refs) {
    if (!cellRange(ref)) {
      continue;
    }
    const existing = Array.from(links.children).find(
      (item) => item.getAttribute("ref") === ref,
    );
    const previousId = existing?.getAttributeNS(relationshipNs, "id");
    if (previousId) {
      removed.add(previousId);
    }
    existing?.remove();
    const link = after[ref];
    if (!link?.target) {
      continue;
    }
    const item = node(doc, "hyperlink", {
      ref,
      ...(link.tooltip ? { tooltip: link.tooltip } : {}),
    });
    if (link.target.startsWith("#")) {
      item.setAttribute("location", link.target.slice(1));
    } else {
      let id: string;
      do {
        id = `rIdFcLink${++next}`;
      } while (ids.has(id));
      ids.add(id);
      const relationship = relations.createElementNS(
        packageRelationshipNs,
        "Relationship",
      );
      relationship.setAttribute("Id", id);
      relationship.setAttribute("Type", `${relationshipNs}/hyperlink`);
      relationship.setAttribute("Target", link.target);
      relationship.setAttribute("TargetMode", "External");
      relationRoot.append(relationship);
      item.setAttributeNS(relationshipNs, "r:id", id);
    }
    links.append(item);
  }
  if (links.children.length && !links.parentNode) {
    const root = doc.documentElement;
    const following = Array.from(root.children).find((item) =>
      worksheetTail.has(item.localName),
    );
    root.insertBefore(links, following || null);
  } else if (!links.children.length) {
    links.remove();
  }
  for (const item of links.children) {
    const id = item.getAttributeNS(relationshipNs, "id");
    if (id) {
      removed.delete(id);
    }
  }
  Array.from(relationRoot.children).forEach((item) => {
    if (
      removed.has(item.getAttribute("Id") || "") &&
      item.getAttribute("Type")?.endsWith("/hyperlink")
    ) {
      item.remove();
    }
  });
  if (relationRoot.children.length) {
    write(zip, relPath, relations);
  } else {
    zip.remove(relPath);
  }
};

const configureProtection = (doc: Document, locked?: boolean) => {
  if (locked === undefined) {
    return;
  }
  const existing = list(doc, "sheetProtection")[0];
  if (!locked) {
    if (existing && !protectionCredentials(existing)) {
      existing.remove();
    }
  } else if (!existing) {
    const root = doc.documentElement;
    list(root, "sheetData")[0].after(
      node(doc, "sheetProtection", { sheet: 1, objects: 1, scenarios: 1 }),
    );
  }
};

const updatePictures = async (
  zip: JSZip,
  path: string,
  doc: Document,
  edit: OfficeSheet,
) => {
  const changes = Object.entries(edit.data.pictureAnchors || {}).filter(
    ([id, anchor]) =>
      JSON.stringify(edit.original?.pictureAnchors?.[Number(id)]) !==
      JSON.stringify(anchor),
  );
  if (!changes.length) {
    return;
  }
  const refs = sheetGraphicRefs(doc, path);
  const relationships = await zip.file(sheetRelatedPart(path))?.async("string");
  const drawing = relationships && sheetDrawingPart(relationships, refs);
  if (!drawing) {
    throw new Error(`Missing source drawing for ${edit.name}`);
  }
  const content = await part(zip, drawing);
  for (const [id, anchor] of changes) {
    const element = content.documentElement.children[Number(id)];
    if (!element || !list(element, "pic").length) {
      throw new Error(`Missing picture ${id} in ${edit.name}`);
    }
    writeSheetAnchor(element, anchor);
  }
  write(zip, drawing, content);
};

const protectionCredentials = (element: Element) =>
  ["password", "hashValue", "saltValue"].some((attribute) =>
    element.hasAttribute(attribute),
  );

const structuralChanges = async (
  zip: JSZip,
  book: Document,
  relationships: Document,
  structure: WorkbookSheet[],
) => {
  const entries = list(book, "sheet");
  const byName = new Map(
    entries.map((entry) => [entry.getAttribute("name"), entry]),
  );
  const originalPaths = worksheetPaths(book, relationships);
  const currentEntries: Element[] = [];
  const paths = new Map<string, string>();
  const referenceNames = new Map<string, string | undefined>();
  const kept = new Set<string>();
  let nextId = Math.max(
    0,
    ...entries.map((entry) => Number(entry.getAttribute("sheetId")) || 0),
  );
  let content: Document | undefined;
  const configureType = async (path: string, mime = worksheetContentType) => {
    content ??= await part(zip, "[Content_Types].xml");
    const root = content.documentElement;
    const type = content.createElementNS(root.namespaceURI, "Override");
    type.setAttribute("PartName", `/${path}`);
    type.setAttribute("ContentType", mime);
    root.append(type);
  };
  for (const entry of structure) {
    const source = entry.source ? byName.get(entry.source) : undefined;
    const sourcePath = entry.source
      ? originalPaths.get(entry.source)
      : undefined;
    let sheet: Element;
    let path: string;
    if (source && sourcePath && entry.original) {
      sheet = source;
      path = sourcePath;
      kept.add(entry.source!);
      if (entry.name !== entry.source) {
        referenceNames.set(entry.source!.toLowerCase(), entry.name);
      }
    } else {
      do {
        nextId++;
        path = `xl/worksheets/sheet${nextId}.xml`;
      } while (zip.file(path));
      const root = relationships.documentElement;
      let id = `rIdFc${nextId}`;
      const used = new Set(
        Array.from(root.children, (item) => item.getAttribute("Id")),
      );
      while (used.has(id)) {
        id += "x";
      }
      const link = relationships.createElementNS(
        root.namespaceURI,
        "Relationship",
      );
      link.setAttribute("Id", id);
      link.setAttribute("Type", worksheetRelationship);
      link.setAttribute("Target", path.slice(3));
      root.append(link);
      sheet = node(book, "sheet", { sheetId: nextId });
      sheet.setAttributeNS(relationshipNs, "r:id", id);
      if (sourcePath) {
        const original = zip.file(sourcePath);
        if (!original) {
          throw new Error(`Missing worksheet ${entry.source}`);
        }
        zip.file(path, await original.async("uint8array"));
        const links = zip.file(sheetRelatedPart(sourcePath));
        if (links) {
          const copied = xml(await links.async("string"));
          for (const relation of list(copied, "Relationship")) {
            const target = relation.getAttribute("Target");
            if (target && relation.getAttribute("TargetMode") !== "External") {
              const resolved = resolveSheetPart(sourcePath, target);
              const drawing =
                resolved &&
                relation.getAttribute("Type")?.endsWith("/drawing") &&
                zip.file(resolved);
              if (drawing && resolved) {
                let serial = nextId;
                let copy: string;
                do {
                  copy = `${resolved.replace(
                    /\.xml$/i,
                    "",
                  )}-fc-${serial++}.xml`;
                } while (zip.file(copy));
                zip.file(copy, await drawing.async("uint8array"));
                const graphics = zip.file(sheetRelatedPart(resolved));
                if (graphics) {
                  zip.file(
                    sheetRelatedPart(copy),
                    await graphics.async("uint8array"),
                  );
                }
                await configureType(
                  copy,
                  "application/vnd.openxmlformats-officedocument.drawing+xml",
                );
                relation.setAttribute("Target", `/${copy}`);
              } else if (resolved) {
                relation.setAttribute("Target", `/${resolved}`);
              } else {
                relation.setAttribute(
                  "Target",
                  new URL(target, `https://sheet.local/${sourcePath}`).pathname,
                );
              }
            }
          }
          write(zip, sheetRelatedPart(path), copied);
        }
      } else {
        zip.file(
          path,
          `<worksheet xmlns="${ns}"><dimension ref="A1"/><sheetData/></worksheet>`,
        );
      }
      await configureType(path);
    }
    sheet.setAttribute("name", entry.name);
    paths.set(entry.name, path);
    currentEntries.push(sheet);
  }
  for (const entry of entries) {
    const oldName = [...byName.entries()].find(
      ([, sheet]) => sheet === entry,
    )?.[0];
    if (oldName && originalPaths.has(oldName) && !kept.has(oldName)) {
      const id = entry.getAttribute("r:id");
      list(relationships, "Relationship")
        .find((relation) => relation.getAttribute("Id") === id)
        ?.remove();
      entry.remove();
      referenceNames.set(oldName.toLowerCase(), undefined);
    } else if (!currentEntries.includes(entry)) {
      currentEntries.push(entry);
    }
  }
  const sheets = list(book, "sheets")[0];
  currentEntries.forEach((entry) => sheets.append(entry));
  const moveIndex = (element: Element, attribute: string, remove = false) => {
    const stored = element.getAttribute(attribute);
    if (stored === null) {
      return;
    }
    const target = currentEntries.indexOf(entries[Number(stored)]);
    if (target >= 0) {
      element.setAttribute(attribute, String(target));
    } else if (remove) {
      element.remove();
    } else {
      element.setAttribute(attribute, "0");
    }
  };
  list(book, "definedName").forEach((name) => {
    moveIndex(name, "localSheetId", true);
    name.textContent = worksheetReferences(
      name.textContent || "",
      referenceNames,
    );
  });
  list(book, "workbookView").forEach((view) => {
    moveIndex(view, "activeTab");
    moveIndex(view, "firstSheet");
  });
  write(zip, "xl/workbook.xml", book);
  write(zip, "xl/_rels/workbook.xml.rels", relationships);
  if (content) {
    write(zip, "[Content_Types].xml", content);
  }
  return { paths, referenceNames };
};

export const editedXlsx = async (
  source: Blob,
  edits: OfficeSheet[],
  structure?: WorkbookSheet[],
) => {
  const zip = await JSZip.loadAsync(source);
  const [book, relationships, styles] = await Promise.all([
    part(zip, "xl/workbook.xml"),
    part(zip, "xl/_rels/workbook.xml.rels"),
    zip.file("xl/styles.xml") ? part(zip, "xl/styles.xml") : undefined,
  ]);
  const applyStyle = styles ? styleWriter(styles) : () => undefined;
  const layout = structure
    ? await structuralChanges(zip, book, relationships, structure)
    : undefined;
  const paths = layout?.paths ?? worksheetPaths(book, relationships);
  const documents = new Map<string, Document>();
  const getDocument = async (path: string) => {
    let doc = documents.get(path);
    if (!doc) {
      doc = await part(zip, path);
      documents.set(path, doc);
    }
    return doc;
  };
  for (const edit of edits) {
    const path = paths.get(edit.name);
    if (!path) {
      throw new Error(`Missing sheet ${edit.name}`);
    }
    const doc = await getDocument(path);
    updateSheet(doc, edit, applyStyle);
    updateSheetView(doc, edit);
    updateAutoFilter(doc, edit);
    await updateLinks(zip, path, doc, edit);
    await updatePictures(zip, path, doc, edit);
  }
  for (const sheet of structure || []) {
    if (sheet.protected !== undefined) {
      configureProtection(
        await getDocument(paths.get(sheet.name)!),
        sheet.protected,
      );
    }
  }
  if (layout?.referenceNames.size) {
    for (const path of paths.values()) {
      const doc = await getDocument(path);
      for (const tag of ["f", "formula1", "formula2", "formula"]) {
        list(doc, tag).forEach((formula) => {
          formula.textContent = worksheetReferences(
            formula.textContent || "",
            layout.referenceNames,
          );
        });
      }
      for (const link of list(doc, "hyperlink")) {
        const location = link.getAttribute("location");
        if (location) {
          link.setAttribute(
            "location",
            worksheetReferences(location, layout.referenceNames),
          );
        }
      }
    }
  }
  for (const [path, doc] of documents) {
    write(zip, path, doc);
  }
  if (styles) {
    write(zip, "xl/styles.xml", styles);
  }
  return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
};
