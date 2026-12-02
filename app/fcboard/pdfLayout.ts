export type PdfScroll = "vertical" | "horizontal" | "wrapped";
export type PdfSpread = "none" | "odd" | "even";

// Slot zero stays empty for an even spread so the cover faces a blank page.
export function pdfLayout(
  count: number,
  scroll: PdfScroll,
  spread: PdfSpread,
  viewportWidth: number,
  viewportHeight: number,
  pageWidth: number,
  pageHeight: number,
) {
  const pair = spread === "none" ? 1 : 2;
  const offset = spread === "even" ? 1 : 0;
  const columns = scroll === "wrapped" ? Math.max(2, pair) : pair;
  const across = scroll === "horizontal";
  const cellWidth = Math.max(viewportWidth / columns, pageWidth, 1);
  const cellHeight = Math.max(viewportHeight, pageHeight, 1) + 12;
  const rows = Math.ceil((count + offset) / columns);
  const cell = (index: number) => ({
    left: (across ? index + offset : (index + offset) % columns) * cellWidth,
    top: across ? 0 : Math.floor((index + offset) / columns) * cellHeight,
  });
  const first = (left: number, top: number) =>
    Math.max(
      0,
      Math.min(
        count - 1,
        (across
          ? Math.floor((left + viewportWidth / (2 * columns)) / cellWidth)
          : Math.floor((top + viewportHeight / 2) / cellHeight) * columns) -
          offset,
      ),
    );
  return {
    columns,
    cellWidth,
    cellHeight,
    cell,
    first,
    width: (across ? count + offset : columns) * cellWidth,
    height: (across ? 1 : rows) * cellHeight - 12,
    anchor(index: number) {
      const { top } = cell(index);
      return {
        left: across
          ? Math.floor((index + offset) / columns) * columns * cellWidth
          : 0,
        top,
      };
    },
  };
}
