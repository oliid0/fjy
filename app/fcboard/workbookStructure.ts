import type { DocumentPage, DocumentReader } from "./documentReader";

export type WorkbookSheet = {
  name: string;
  source?: string;
  original?: boolean;
  pageIds: number[];
  protected?: boolean;
};

export const workbookStructure = (pages: DocumentPage[], order?: string[]) => {
  const names = new Map<string, WorkbookSheet>();
  for (const { index, sheet } of pages) {
    if (sheet) {
      const source = names.get(sheet.name) ?? {
        name: sheet.name,
        source: sheet.name,
        original: true,
        pageIds: [],
      };
      source.pageIds.push(index);
      names.set(sheet.name, source);
    }
  }
  return [...new Set([...(order || []), ...names.keys()])].flatMap((name) => {
    const sheet = names.get(name);
    return sheet ? [sheet] : [];
  });
};

export const validWorksheetName = (
  value: string,
  sheets: WorkbookSheet[],
  except?: WorkbookSheet,
) =>
  value.length > 0 &&
  value.length <= 31 &&
  !/[\\/[\]*?:]/u.test(value) &&
  [...value].every((character) => character.charCodeAt(0) >= 32) &&
  !value.startsWith("'") &&
  !value.endsWith("'") &&
  !sheets.some(
    (sheet) =>
      sheet !== except && sheet.name.toLowerCase() === value.toLowerCase(),
  );

export const newWorksheetName = (sheets: WorkbookSheet[], source?: string) => {
  if (!source) {
    let index = 1;
    while (!validWorksheetName(`Sheet${index}`, sheets)) {
      index++;
    }
    return `Sheet${index}`;
  }
  let index = 2;
  for (;;) {
    const suffix = ` (${index++})`;
    const candidate = source.slice(0, 31 - suffix.length) + suffix;
    if (validWorksheetName(candidate, sheets)) {
      return candidate;
    }
  }
};

export const workbookReader = (
  reader: DocumentReader,
  sheets: WorkbookSheet[],
): DocumentReader => {
  const pages: DocumentPage[] = [];
  const routes = new Map<
    number,
    {
      source?: number;
      entry: WorkbookSheet;
      sheet: NonNullable<DocumentPage["sheet"]>;
    }
  >();
  for (const entry of sheets) {
    const original =
      entry.source === undefined
        ? []
        : reader.pages.filter(({ sheet }) => sheet?.name === entry.source);
    entry.pageIds.forEach((id, offset) => {
      const from = original[offset];
      const sheet = {
        name: entry.name,
        start: from?.sheet?.start ?? 0,
        end: from?.sheet?.end ?? 79,
      };
      const name =
        entry.pageIds.length === 1
          ? entry.name
          : `${entry.name} · ${sheet.start + 1}–${sheet.end + 1}`;
      routes.set(id, { source: from?.index, entry, sheet });
      pages.push({ index: id, name, sheet });
    });
  }
  return {
    ...reader,
    pages,
    render: async (id, width, signal) => {
      signal?.throwIfAborted();
      const route = routes.get(id);
      if (!route) {
        throw new Error("Worksheet page is unavailable");
      }
      const frame =
        route.source === undefined
          ? {
              ratio: 0,
              text: "",
              sheet: {
                ...route.sheet,
                data: { name: route.sheet.name, rows: {} },
              },
            }
          : await reader.render(route.source, width, signal);
      signal?.throwIfAborted();
      return frame.sheet
        ? {
            ...frame,
            sheet: {
              ...frame.sheet,
              name: route.entry.name,
              protected:
                route.entry.protected ??
                ("protected" in frame.sheet
                  ? frame.sheet.protected
                  : undefined),
            },
          }
        : frame;
    },
  };
};

// Skip Excel string literals and references to external workbooks.
const formulaSheet =
  /"(?:[^"]|"")*"|(?:\[[^\]]+\])?(?:'(?:[^']|'')+'|[\p{L}\p{N}_.]+)(?::(?:'(?:[^']|'')+'|[\p{L}\p{N}_.]+))?!/gu;

export const worksheetReferences = (
  formula: string,
  names: ReadonlyMap<string, string | undefined>,
) =>
  formula.replace(formulaSheet, (token) => {
    if (token.startsWith('"') || token.includes("[")) {
      return token;
    }
    const old = token
      .slice(0, -1)
      .split(":")
      .map((value) => value.replace(/^'|'$/g, "").replace(/''/g, "'"));
    if (!old.some((name) => names.has(name.toLowerCase()))) {
      return token;
    }
    const updated = old.map((name) =>
      names.has(name.toLowerCase()) ? names.get(name.toLowerCase()) : name,
    );
    return updated.some((name) => name === undefined)
      ? "#REF!"
      : `'${updated.join(":").replace(/'/g, "''")}'!`;
  });
