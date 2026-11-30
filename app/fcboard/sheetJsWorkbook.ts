import { read, utils } from "xlsx";

import { readOfficeCsv } from "./officeCsv";
import { legacySheetProtection } from "./legacySheetProtection";

import type { CellObject } from "xlsx";
import type { DocumentPage } from "./documentReader";
import type { NativeSheetPage } from "./officeSheets";

const ROWS_PER_PAGE = 80;

export const sheetJsWorkbook = async (
  buffer: ArrayBuffer,
  extension?: string,
) => {
  const csv =
    extension === "csv" || extension === "tsv"
      ? readOfficeCsv(buffer, extension === "tsv")
      : undefined;
  const book = csv
    ? utils.book_new()
    : read(buffer, { cellStyles: true, dense: true });
  if (csv) {
    utils.book_append_sheet(
      book,
      utils.aoa_to_sheet(csv.rows, { dense: true }),
      "Sheet1",
    );
  }
  const protections = await legacySheetProtection(buffer);
  const csvColumns =
    csv &&
    Array.from(
      {
        length: csv.rows.reduce(
          (count, row) => Math.max(count, Math.min(16384, row.length)),
          0,
        ),
      },
      (_, column) => ({
        first: column,
        last: column,
        width: Math.min(
          300,
          Math.max(
            70,
            ...csv.rows
              .slice(0, 10)
              .map((row) => (row[column]?.length || 0) * 8),
          ),
        ),
      }),
    );
  const pages: DocumentPage[] = [];
  for (const name of book.SheetNames) {
    const sheet = book.Sheets[name];
    const range = utils.decode_range(sheet["!ref"] || "A1:A1");
    for (let start = 0; start <= range.e.r; start += ROWS_PER_PAGE) {
      const end = Math.min(range.e.r, start + ROWS_PER_PAGE - 1);
      pages.push({
        index: pages.length,
        name:
          range.e.r >= ROWS_PER_PAGE
            ? `${name} · ${start + 1}–${end + 1}`
            : name,
        sheet: { name, start, end },
      });
    }
  }
  const rowsForPage = (index: number): NativeSheetPage => {
    const section = pages[index]?.sheet;
    if (!section) {
      throw new Error("Worksheet page is unavailable");
    }
    const source = book.Sheets[section.name];
    const protection = protections[book.SheetNames.indexOf(section.name)];
    const dense = source["!data"] as (CellObject[] | undefined)[] | undefined;
    const rows: NativeSheetPage["rows"] = [];
    const links: NonNullable<NativeSheetPage["links"]> = [];
    for (let row = section.start; row <= section.end; row++) {
      const cells = (dense?.[row] || []).flatMap((cell, column) => {
        if (!cell) {
          return [];
        }
        if (cell.l?.Target) {
          links.push({
            ref: utils.encode_cell({ r: row, c: column }),
            target: cell.l.Target,
            tooltip: cell.l.Tooltip,
          });
        }
        return [
          {
            column,
            value: String(cell.v ?? ""),
            formula: cell.f,
            style: typeof cell.s === "number" ? cell.s : undefined,
          },
        ];
      });
      const metric = source["!rows"]?.[row];
      if (cells.length || metric) {
        rows.push({
          row,
          cells,
          height:
            metric?.hpx ?? (metric?.hpt ? (metric.hpt * 96) / 72 : undefined),
          hidden: metric?.hidden,
        });
      }
    }
    return {
      rows,
      links,
      filter: source["!autofilter"]
        ? { ref: source["!autofilter"].ref, filters: [] }
        : undefined,
      protected: protection?.protected ?? !!source["!protect"],
      protectionCredentials:
        protection?.protectionCredentials ?? !!source["!protect"]?.password,
      merges: (source["!merges"] || []).map((range) =>
        utils.encode_range(range),
      ),
      columns:
        csvColumns ||
        (source["!cols"] || []).flatMap((metric, index) =>
          metric
            ? [
                {
                  first: index,
                  last: index,
                  width: metric.wpx,
                  hidden: metric.hidden,
                },
              ]
            : [],
        ),
    };
  };
  return { pages, rowsForPage };
};
