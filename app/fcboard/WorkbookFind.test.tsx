import { fireEvent, screen, waitFor } from "@testing-library/react";
import { t } from "@fcboard/fcboard/i18n";

import { WorkbookFind } from "./office/WorkbookFind";
import { sheetRows } from "./officeSheets";
import { render } from "./test/render";

it("finds the next spreadsheet cell across streamed chunks and replaces its actual content", async () => {
  const pages = [
    { index: 0, name: "Data 1", sheet: { name: "Data", start: 0, end: 79 } },
    { index: 1, name: "Data 2", sheet: { name: "Data", start: 80, end: 159 } },
    { index: 2, name: "Later", sheet: { name: "Later", start: 0, end: 79 } },
  ];
  const first = sheetRows("Data", 0, 79, []);
  const second = sheetRows("Data", 80, 159, [
    { row: 81, cells: [{ column: 1, value: "Find [this]" }] },
  ]);
  const read = vi.fn(async (index: number) => ({
    ratio: 0,
    text: "",
    sheet: index === 0 ? first : second,
  }));
  const locate = vi.fn();
  const apply = vi.fn();
  render(
    <WorkbookFind
      reader={{ pages, showThumbnails: false, render: read, close() {} }}
      pages={pages}
      active={0}
      edits={new Map()}
      replaceOpen
      setReplaceOpen={() => {}}
      locate={locate}
      apply={apply}
      close={() => {}}
    />,
  );
  fireEvent.change(screen.getByRole("textbox", { name: t("fcboard.search") }), {
    target: { value: "[this]" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.document_next_match") }),
  );
  await waitFor(() =>
    expect(locate).toHaveBeenCalledWith({ page: 1, row: 81, column: 1 }),
  );
  expect(read.mock.calls.map(([index]) => index)).toEqual([0, 1]);
  fireEvent.change(
    screen.getByRole("textbox", { name: t("fcboard.office_replacement") }),
    {
      target: { value: "$&" },
    },
  );
  fireEvent.click(
    screen.getByRole("button", { name: t("fcboard.office_replace_current") }),
  );
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  const next = apply.mock.calls[0][0].get(1);
  expect(next.data.rows[1].cells[1].text).toBe("Find $&");
  expect(second.data.rows![1].cells[1].text).toBe("Find [this]");
  expect(read.mock.calls.map(([index]) => index)).toEqual([0, 1, 1]);
});
