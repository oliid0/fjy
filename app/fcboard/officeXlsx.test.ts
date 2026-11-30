import JSZip from "jszip";
import { read, utils, write } from "xlsx";
import { blobToArrayBuffer } from "@fcboard/fcboard/data/blob";

import { editedXlsx, openXlsxLayouts } from "./officeXlsx";
import { editedWorkbook, sheetRows, workbookExtension } from "./officeSheets";

import type { OfficeCellStyle } from "./officeSheets";

it("reads real Excel drawing relationships and saves an independently moved image in a copied sheet", async () => {
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([["Diagram"]]), "Source");
  const zip = await JSZip.loadAsync(
    write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer,
  );
  const worksheet = "xl/worksheets/sheet1.xml";
  const sheet = await zip.file(worksheet)!.async("string");
  const ns =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
  const picture =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jT1sAAAAASUVORK5CYII=";
  zip.file(
    worksheet,
    sheet.replace(
      "</worksheet>",
      `<drawing xmlns:r="${ns}" r:id="draw"/><picture xmlns:r="${ns}" r:id="back"/></worksheet>`,
    ),
  );
  zip.file(
    "xl/worksheets/_rels/sheet1.xml.rels",
    `<Relationships xmlns="${rels}"><Relationship Id="draw" Type="${ns}/drawing" Target="../drawings/drawing1.xml"/><Relationship Id="back" Type="${ns}/image" Target="../media/pixel.png"/></Relationships>`,
  );
  zip.file(
    "xl/drawings/drawing1.xml",
    `<wsDr xmlns="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${ns}"><oneCellAnchor><from><col>0</col><colOff>95250</colOff><row>0</row><rowOff>0</rowOff></from><ext cx="381000" cy="190500"/><pic><nvPicPr><cNvPr id="1" name="Diagram"/></nvPicPr><blipFill><a:blip r:embed="img"/></blipFill></pic><clientData/></oneCellAnchor></wsDr>`,
  );
  zip.file(
    "xl/drawings/_rels/drawing1.xml.rels",
    `<Relationships xmlns="${rels}"><Relationship Id="img" Type="${ns}/image" Target="../media/pixel.png"/></Relationships>`,
  );
  zip.file("xl/media/pixel.png", picture, { base64: true });
  const types = await zip.file("[Content_Types].xml")!.async("string");
  zip.file(
    "[Content_Types].xml",
    types.replace(
      "</Types>",
      '<Default Extension="png" ContentType="image/png"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>',
    ),
  );
  const bytes = await zip.generateAsync({ type: "arraybuffer" });
  const open = await openXlsxLayouts(bytes);
  const visuals = await (await open("Source"))!.readVisuals(0, 79);
  expect(visuals?.background).toBe(`data:image/png;base64,${picture}`);
  expect(visuals?.pictures[0]).toMatchObject({
    alt: "Diagram",
    anchor: { from: { row: 0, column: 0, dx: 10 }, width: 40, height: 20 },
  });
  const original = sheetRows("Copy", 0, 79, [], [], { visuals });
  const anchor = {
    from: { row: 2, column: 1, dx: 4, dy: 6 },
    width: 55,
    height: 25,
  };
  const saved = await editedXlsx(
    new Blob([bytes]),
    [
      {
        ...original,
        original: original.data,
        data: { ...original.data, pictureAnchors: { 0: anchor } },
      },
    ],
    [
      { name: "Source", source: "Source", original: true, pageIds: [0] },
      { name: "Copy", source: "Source", pageIds: [1] },
    ],
  );
  const reopen = await openXlsxLayouts(await blobToArrayBuffer(saved));
  const source = await (await reopen("Source"))!.readVisuals(0, 79);
  const copied = await (await reopen("Copy"))!.readVisuals(0, 79);
  expect(source).toEqual(visuals);
  expect(copied?.pictures[0].anchor).toEqual(anchor);
  expect(copied?.pictures[0].part).not.toBe(visuals?.pictures[0].part);
});

it("saves frozen panes, column widths, row height and an edited number format", async () => {
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([[5, 0.125, 20], [10]]);
  sheet["!cols"] = [{ wch: 10 }, { wch: 12 }, { wch: 24 }];
  utils.book_append_sheet(book, sheet, "Source");
  const bytes = write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  const load = await openXlsxLayouts(bytes);
  const layout = await load("Source");
  const initial = sheetRows(
    "Source",
    0,
    1,
    [
      {
        row: 0,
        cells: [
          { column: 0, value: "5" },
          { column: 1, value: "0.125" },
          { column: 2, value: "20" },
        ],
      },
    ],
    layout?.styles,
  );
  const data = structuredClone(initial.data);
  data.freeze = "B2";
  data.cols = { 1: { width: 180, hide: true } };
  data.rows![0].height = 48;
  const percent: OfficeCellStyle = { format: "percent" };
  data.styles = [...(data.styles || []), percent];
  data.rows![0].cells[1].style = data.styles.length - 1;
  const saved = await editedXlsx(new Blob([bytes]), [
    { ...initial, original: initial.data, data },
  ]);
  const output = await blobToArrayBuffer(saved);
  const zip = await JSZip.loadAsync(output);
  const xml = await zip.file("xl/worksheets/sheet1.xml")!.async("string");
  expect(xml).toMatch(
    /<pane[^>]*xSplit="1"[^>]*ySplit="1"[^>]*topLeftCell="B2"/,
  );
  expect(xml).toMatch(/<row[^>]*r="1"[^>]*ht="36"/);
  expect(xml).toMatch(/<col[^>]*min="2"[^>]*max="2"[^>]*hidden="1"/);
  expect(xml).toMatch(/<col[^>]*min="3"[^>]*max="3"/);
  const sheetAgain = read(output, { cellNF: true }).Sheets.Source;
  expect(sheetAgain.B1).toMatchObject({ v: 0.125, z: "0.00%" });
});

it("saves the active row-page edit into an actual different workbook format", async () => {
  const book = utils.book_new();
  utils.book_append_sheet(
    book,
    utils.aoa_to_sheet([["Original", 3]]),
    "Source",
  );
  const bytes = write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  const source = new File([bytes], "sample.xlsx");
  source.arrayBuffer = async () => bytes;
  const original = sheetRows("Source", 0, 0, [
    {
      row: 0,
      cells: [
        { column: 0, value: "Original" },
        { column: 1, value: "3" },
      ],
    },
  ]);
  const data = structuredClone(original.data);
  data.rows![0].cells[0].text = "Edited";
  const exported = await editedWorkbook(
    source,
    [{ ...original, original: original.data, data }],
    undefined,
    "ods",
  );
  const zip = await JSZip.loadAsync(exported);
  expect(await zip.file("mimetype")!.async("string")).toBe(
    "application/vnd.oasis.opendocument.spreadsheet",
  );
  expect(read(await blobToArrayBuffer(exported)).Sheets.Source.A1.v).toBe(
    "Edited",
  );
});

it("writes the real filters and sort to a worksheet without shortening the original range", async () => {
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([
    ["Name", "Grade"],
    ["Alice", 20],
  ]);
  sheet["!autofilter"] = { ref: "A1:B157" };
  utils.book_append_sheet(book, sheet, "Source");
  const bytes = write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  const layouts = await openXlsxLayouts(bytes);
  const page = sheetRows("Source", 0, 79, [], [], await layouts("Source"));
  expect(page.data.autofilter?.ref).toBe("A1:B80");
  const saved = await editedXlsx(new Blob([bytes]), [
    {
      ...page,
      original: page.data,
      data: {
        ...page.data,
        autofilter: {
          ref: "A1:B80",
          filters: [{ ci: 0, operator: "in", value: ["Alice", ""] }],
          sort: { ci: 1, order: "desc" },
        },
      },
    },
  ]);
  const embedded = await openXlsxLayouts(await blobToArrayBuffer(saved));
  expect((await embedded("Source"))?.filter).toEqual({
    ref: "A1:B157",
    filters: [{ ci: 0, operator: "in", value: ["Alice", ""] }],
    sort: { ci: 1, order: "desc" },
  });
});

it("round-trips edited Excel links while keeping links in other row pages", async () => {
  const book = utils.book_new();
  const sheet = utils.aoa_to_sheet([
    ["Website", "Move"],
    ...Array.from({ length: 79 }, () => []),
    ["Chapter"],
  ]);
  sheet.A1.l = { Target: "https://old.example/", Tooltip: "Old link" };
  sheet.A81.l = { Target: "https://other.example/" };
  utils.book_append_sheet(book, sheet, "Main");
  utils.book_append_sheet(book, utils.aoa_to_sheet([["Text"]]), "Part two");
  const base = write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  const load = await openXlsxLayouts(base);
  const layout = await load("Main");
  const first = sheetRows(
    "Main",
    0,
    79,
    [
      {
        row: 0,
        cells: [
          { column: 0, value: "Website" },
          { column: 1, value: "Move" },
        ],
      },
    ],
    [],
    layout,
  );
  expect(first.data.links).toEqual({
    A1: { target: "https://old.example/", tooltip: "Old link" },
  });
  const output = await editedXlsx(new Blob([base]), [
    {
      ...first,
      original: first.data,
      data: {
        ...first.data,
        links: { B1: { target: "#'Part two'!A1", tooltip: "Open part two" } },
      },
    },
  ]);
  const bytes = await blobToArrayBuffer(output);
  const saved = read(bytes, { type: "array" }).Sheets.Main;
  expect(saved.A1.l).toBeUndefined();
  expect(saved.B1.l).toMatchObject({
    Target: "#'Part two'!A1",
    Tooltip: "Open part two",
  });
  expect(saved.A81.l.Target).toBe("https://other.example/");
});

it("preserves workbook parts and untouched cells when saving an edited row range", async () => {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Samples" r:id="rId4"/></sheets></workbook>',
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/custom.xml"/></Relationships>',
  );
  zip.file(
    "xl/worksheets/custom.xml",
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:B100"/><sheetData><row r="81"><c r="A81"><v>13</v></c><c r="B81" s="2"><f>A81+5</f><v>18</v></c></row><row r="100"><c r="A100"><v>22</v></c></row></sheetData></worksheet>',
  );
  zip.file("xl/charts/chart1.xml", "<chart>untouched</chart>");
  zip.file("xl/vbaProject.bin", new Uint8Array([1, 2, 3, 4]));
  const original = sheetRows("Samples", 80, 89, [
    {
      row: 80,
      cells: [
        { column: 0, value: "13" },
        { column: 1, value: "18", formula: "A81+5" },
      ],
    },
  ]);
  const data = structuredClone(original.data);
  data.rows![0].cells[0].text = "期末成绩";
  const result = await editedXlsx(await zip.generateAsync({ type: "blob" }), [
    { ...original, data, original: original.data },
  ]);
  const saved = await JSZip.loadAsync(result);
  expect(await saved.file("xl/vbaProject.bin")!.async("uint8array")).toEqual(
    new Uint8Array([1, 2, 3, 4]),
  );
  expect(await saved.file("xl/charts/chart1.xml")!.async("string")).toBe(
    "<chart>untouched</chart>",
  );
  const xml = await saved.file("xl/worksheets/custom.xml")!.async("string");
  expect(xml).toContain('r="A81" t="inlineStr"');
  expect(xml).toContain("期末成绩");
  expect(xml).toContain('<c r="B81" s="2"><f>A81+5</f><v>18</v></c>');
  expect(xml).toContain('<c r="A100"><v>22</v></c>');
});

it("projects frozen columns and worksheet metrics into the editable grid", () => {
  const page = sheetRows(
    "Samples",
    80,
    159,
    [
      {
        row: 80,
        height: 38,
        hidden: true,
        cells: [{ column: 1, value: "9", formula: "A81+1" }],
      },
    ],
    [],
    {
      columns: [{ first: 1, last: 2, width: 145, hidden: true }],
      freezeColumns: 1,
    },
  );
  expect(page.data).toMatchObject({
    freeze: "B1",
    cols: { 1: { width: 145, hide: true }, 2: { width: 145, hide: true } },
    rows: { 0: { height: 38, hide: true, cells: { 1: { text: "=A81+1" } } } },
  });
});

it.each([
  ["xls", "biff8"],
  ["ods", "ods"],
  ["csv", "csv"],
] as const)(
  "reads the edited cell back from a real %s workbook",
  async (ext, bookType) => {
    const book = utils.book_new();
    utils.book_append_sheet(
      book,
      utils.aoa_to_sheet([["Original", 4]]),
      "Sheet1",
    );
    const bytes = write(book, { bookType, type: "array" }) as ArrayBuffer;
    const source = new File([bytes], `sample.${ext}`);
    // jsdom's File implements FileReader but lacks Blob.arrayBuffer().
    source.arrayBuffer = async () => bytes;
    const original = sheetRows("Sheet1", 0, 0, [
      {
        row: 0,
        cells: [
          { column: 0, value: "Original" },
          { column: 1, value: "4" },
        ],
      },
    ]);
    const data = structuredClone(original.data);
    data.rows![0].cells[0].text = "期末成绩";
    const saved = await editedWorkbook(source, [
      { ...original, data, original: original.data },
    ]);
    const output = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(saved);
    });
    const reread = read(output);
    expect(workbookExtension(source.name)).toBe(ext);
    expect(reread.Sheets[reread.SheetNames[0]].A1.v).toBe("期末成绩");
    expect(reread.Sheets[reread.SheetNames[0]].B1.v).toBe(4);
  },
);

it("round-trips validation in a visible range and preserves other rows and custom formulas", async () => {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Samples" r:id="r1"/></sheets></workbook>',
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/custom.xml"/></Relationships>',
  );
  zip.file(
    "xl/worksheets/custom.xml",
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/><dataValidations count="2"><dataValidation type="list" allowBlank="1" sqref="B79:B84"><formula1>"Yes,No"</formula1></dataValidation><dataValidation type="custom" sqref="C82"><formula1>ISNUMBER(C82)</formula1></dataValidation></dataValidations></worksheet>',
  );
  const layouts = await openXlsxLayouts(
    await zip.generateAsync({ type: "arraybuffer" }),
  );
  const layout = await layouts("Samples");
  const sheet = sheetRows("Samples", 80, 82, [], [], {
    ...layout,
    merges: ["A81:B81", "C80:C81"],
  });
  expect(sheet.data.merges).toEqual(["A1:B1"]);
  expect(sheet.data.validations).toEqual([
    {
      refs: ["B1:B3"],
      mode: "cell",
      type: "list",
      required: false,
      value: "Yes,No",
    },
  ]);
  const [previous] = sheet.data.validations!;
  const output = await editedXlsx(await zip.generateAsync({ type: "blob" }), [
    {
      ...sheet,
      original: sheet.data,
      data: {
        ...sheet.data,
        validations: [{ ...previous, value: "Maybe,No" }],
      },
    },
  ]);
  const bytes = new Uint8Array(
    await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = reject;
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(output);
    }),
  );
  const saved = await JSZip.loadAsync(bytes);
  const xml = await saved.file("xl/worksheets/custom.xml")!.async("string");
  expect(xml).toContain('sqref="B79:B80 B84"');
  expect(xml).toContain('sqref="B81:B83"');
  expect(xml).toContain('"Maybe,No"');
  expect(xml).toContain("ISNUMBER(C82)");
});

it("reorders real workbook tabs and preserves active sheet and local name identity", async () => {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="First" r:id="r1"/><sheet name="Second" r:id="r2"/></sheets><definedNames><definedName name="Print" localSheetId="0">First!A1</definedName></definedNames></workbook>',
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="r2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
  );
  const blob = await editedXlsx(
    await zip.generateAsync({ type: "blob" }),
    [],
    [
      { name: "Second", source: "Second", original: true, pageIds: [1] },
      { name: "First", source: "First", original: true, pageIds: [0] },
    ],
  );
  const output = await JSZip.loadAsync(blob);
  const xml = await output.file("xl/workbook.xml")!.async("string");
  const stored = new DOMParser().parseFromString(xml, "text/xml");
  expect(
    Array.from(stored.querySelectorAll("sheet"), (sheet) =>
      sheet.getAttribute("name"),
    ),
  ).toEqual(["Second", "First"]);
  expect(stored.querySelector("workbookView")?.getAttribute("activeTab")).toBe(
    "1",
  );
  expect(
    stored.querySelector("definedName")?.getAttribute("localSheetId"),
  ).toBe("1");
});

it("saves additions, copies, renamed tabs, deleted tabs and protection to an actual XLSX", async () => {
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([["Source", 42]]), "Before");
  const summary = utils.aoa_to_sheet([["Summary", 42]]);
  summary.B1.f = "Before!B1";
  utils.book_append_sheet(book, summary, "Summary");
  utils.book_append_sheet(book, utils.aoa_to_sheet([["Delete me"]]), "Discard");
  const source = write(book, {
    bookType: "xlsx",
    type: "array",
  }) as ArrayBuffer;
  const copy = sheetRows("Before (2)", 0, 0, [
    {
      row: 0,
      cells: [
        { column: 0, value: "Source" },
        { column: 1, value: "42" },
      ],
    },
  ]);
  const data = structuredClone(copy.data);
  data.rows![0].cells[0].text = "Edited copy";
  const saved = await editedXlsx(
    new Blob([source]),
    [{ ...copy, original: copy.data, data }],
    [
      {
        name: "Renamed",
        source: "Before",
        original: true,
        pageIds: [0],
        protected: true,
      },
      { name: "Before (2)", source: "Before", pageIds: [3] },
      { name: "New", pageIds: [4] },
      { name: "Summary", source: "Summary", original: true, pageIds: [1] },
    ],
  );
  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(saved);
  });
  const reopened = read(bytes);
  expect(reopened.SheetNames).toEqual([
    "Renamed",
    "Before (2)",
    "New",
    "Summary",
  ]);
  expect(reopened.Sheets.Renamed.A1.v).toBe("Source");
  expect(reopened.Sheets["Before (2)"].A1.v).toBe("Edited copy");
  expect(reopened.Sheets.Summary.B1.f).toBe("'Renamed'!B1");
  const metadata = await openXlsxLayouts(bytes);
  expect(await metadata("Renamed")).toMatchObject({ protected: true });
});

it.each([
  ["xls", "biff8"],
  ["ods", "ods"],
] as const)(
  "persists worksheet changes and actual protection in %s",
  async (extension, bookType) => {
    const book = utils.book_new();
    utils.book_append_sheet(book, utils.aoa_to_sheet([["keep", 7]]), "Old");
    utils.book_append_sheet(book, utils.aoa_to_sheet([["remove"]]), "Deleted");
    const data = write(book, { bookType, type: "array" }) as ArrayBuffer;
    const file = new File([data], `workbook.${extension}`);
    file.arrayBuffer = async () => data;
    const saved = await editedWorkbook(
      file,
      [],
      [
        {
          name: "Renamed",
          source: "Old",
          original: true,
          pageIds: [0],
          protected: true,
        },
        { name: "Copy", source: "Old", pageIds: [2] },
        { name: "New", pageIds: [3] },
      ],
    );
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = reject;
      reader.readAsArrayBuffer(saved);
    });
    const { sheetJsWorkbook } = await import("./sheetJsWorkbook");
    const opened = await sheetJsWorkbook(bytes, extension);
    expect(opened.pages.map((page) => page.sheet?.name)).toEqual([
      "Renamed",
      "Copy",
      "New",
    ]);
    expect(opened.rowsForPage(0).protected).toBe(true);
    expect(opened.rowsForPage(1).rows[0].cells[0].value).toBe("keep");
  },
);

it("preserves CSV text, separators, and BOM when writing actual edited records", async () => {
  const data = new TextEncoder().encode(
    '\uFEFFsep=;\r\n001;"北京;教室"\r\n002;"a""b"',
  );
  const file = new File([data], "sample.csv");
  file.arrayBuffer = async () => data.buffer as ArrayBuffer;
  const first = sheetRows("Sheet1", 0, 1, [
    {
      row: 0,
      cells: [
        { column: 0, value: "001" },
        { column: 1, value: "北京;教室" },
      ],
    },
  ]);
  const edit = structuredClone(first.data);
  edit.rows![0].cells[1].text = "广州;教室";
  const saved = await editedWorkbook(file, [
    { ...first, data: edit, original: first.data, end: 0 },
  ]);
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsText(saved);
  });
  expect(text).toContain('sep=;\r\n001;"广州;教室"');
  expect(text).toContain('002;"a""b"');
});
