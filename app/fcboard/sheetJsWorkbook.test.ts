import { utils, write } from "xlsx";

import { sheetJsWorkbook } from "./sheetJsWorkbook";

it.each(["biff8", "ods", "csv"] as const)(
  "only returns requested row data for %s",
  async (bookType) => {
    const book = utils.book_new();
    const data = Array.from({ length: 164 }, (_, i) => [`row ${i + 1}`, i + 1]);
    utils.book_append_sheet(book, utils.aoa_to_sheet(data), "Sample");
    const reader = await sheetJsWorkbook(
      write(book, { bookType, type: "array" }) as ArrayBuffer,
    );
    expect(reader.pages).toHaveLength(3);
    const page = reader.rowsForPage(1);
    expect(page.rows).toHaveLength(80);
    expect(page.rows[0]).toMatchObject({
      row: 80,
      cells: [{ value: "row 81" }, { value: "81" }],
    });
    expect(page.rows[79].row).toBe(159);
  },
);
