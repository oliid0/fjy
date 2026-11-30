import type {
  SheetAnchorPoint,
  SheetPictureAnchor,
  SheetVisuals,
} from "./officeSheetMedia";

type CellRect = {
  left: number;
  top: number;
  l: number;
  t: number;
  width: number;
  height: number;
};
type MediaGrid = {
  start: number;
  rows: number;
  columns: number;
  cell: (row: number, column: number) => CellRect;
  viewport: () => { left: number; top: number; width: number; height: number };
  anchor: (id: number) => SheetPictureAnchor | undefined;
  commit?: (id: number, anchor: SheetPictureAnchor) => void;
};

const findAxis = (
  coordinate: number,
  length: number,
  at: (index: number) => { start: number; size: number },
) => {
  let begin = 0;
  let end = Math.max(0, length - 1);
  while (begin < end) {
    const middle = Math.floor((begin + end) / 2);
    const cell = at(middle);
    if (coordinate < cell.start + cell.size) {
      end = middle;
    } else {
      begin = middle + 1;
    }
  }
  return { index: begin, offset: Math.max(0, coordinate - at(begin).start) };
};

export const mountSheetMedia = (
  sheet: HTMLElement,
  visuals: SheetVisuals,
  grid: MediaGrid,
) => {
  const doc = sheet.ownerDocument;
  const canvas = sheet.querySelector("canvas");
  if (visuals.background && canvas) {
    canvas.style.backgroundImage = `url("${visuals.background}")`;
    canvas.style.backgroundRepeat = "repeat";
  }
  const layer = doc.createElement("div");
  layer.className = "fc-sheet-media";
  sheet.append(layer);
  const displayPoint = (point: SheetAnchorPoint) => {
    const local = point.row - grid.start;
    const row = Math.max(0, Math.min(grid.rows - 1, local));
    const cell = grid.cell(row, point.column);
    const overflow = (local - row) * 25;
    return {
      l: cell.l + point.dx,
      t: cell.t + point.dy + overflow,
      left: cell.left + point.dx,
      top: cell.top + point.dy + overflow,
    };
  };
  const logicalPoint = (x: number, y: number): SheetAnchorPoint => {
    const column = findAxis(x, grid.columns, (col) => {
      const cell = grid.cell(0, col);
      return { start: cell.l, size: cell.width };
    });
    const row = findAxis(y, grid.rows, (index) => {
      const cell = grid.cell(index, 0);
      return { start: cell.t, size: cell.height };
    });
    return {
      row: grid.start + row.index,
      column: column.index,
      dx: column.offset,
      dy: row.offset,
    };
  };
  let selected: number | undefined;
  const items = visuals.pictures.map((picture) => {
    const item = doc.createElement("div");
    item.className = "fc-sheet-picture";
    const image = doc.createElement("img");
    image.src = picture.src;
    image.alt = picture.alt;
    image.draggable = false;
    item.append(image);
    if (grid.commit) {
      item.dataset.editable = "true";
      for (const side of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
        const handle = doc.createElement("span");
        handle.dataset.resize = side;
        item.append(handle);
      }
    }
    layer.append(item);
    return { picture, item };
  });
  const anchorFor = (picture: SheetVisuals["pictures"][number]) =>
    grid.anchor(picture.id) ?? picture.anchor;
  const rectangle = (anchor: SheetPictureAnchor) => {
    const from = displayPoint(anchor.from);
    if ("to" in anchor) {
      const to = displayPoint(anchor.to);
      return {
        ...from,
        width: Math.max(1, to.l - from.l),
        height: Math.max(1, to.t - from.t),
      };
    }
    return { ...from, width: anchor.width, height: anchor.height };
  };
  const style = (
    element: HTMLElement,
    rect: { left: number; top: number; width: number; height: number },
  ) => {
    element.style.left = `${rect.left}px`;
    element.style.top = `${rect.top}px`;
    element.style.width = `${rect.width}px`;
    element.style.height = `${rect.height}px`;
  };
  const refresh = () => {
    const viewport = grid.viewport();
    style(layer, viewport);
    items.forEach(({ picture, item }) => {
      style(item, rectangle(anchorFor(picture)));
      item.toggleAttribute("data-selected", picture.id === selected);
    });
  };
  if (grid.commit) {
    sheet.addEventListener("pointerdown", (event) => {
      if (!(event.target as Element).closest(".fc-sheet-picture")) {
        selected = undefined;
        refresh();
      }
    });
    items.forEach(({ picture, item }) => {
      item.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        selected = picture.id;
        refresh();
        const start = anchorFor(picture);
        const rect = rectangle(start);
        const direction = (event.target as HTMLElement).dataset.resize || "";
        const { clientX, clientY, pointerId } = event;
        item.setPointerCapture(pointerId);
        let latest = rect;
        let moved = false;
        const move = (touch: PointerEvent) => {
          const dx = touch.clientX - clientX;
          const dy = touch.clientY - clientY;
          if (!moved && Math.hypot(dx, dy) < 2) {
            return;
          }
          moved = true;
          const x = direction
            ? direction.includes("w")
              ? Math.min(dx, rect.width - 8)
              : 0
            : dx;
          const y = direction
            ? direction.includes("n")
              ? Math.min(dy, rect.height - 8)
              : 0
            : dy;
          latest = {
            ...rect,
            l: rect.l + x,
            t: rect.t + y,
            left: rect.left + x,
            top: rect.top + y,
            width: Math.max(
              8,
              rect.width -
                (direction.includes("w") ? x : 0) +
                (direction.includes("e") ? dx : 0),
            ),
            height: Math.max(
              8,
              rect.height -
                (direction.includes("n") ? y : 0) +
                (direction.includes("s") ? dy : 0),
            ),
          };
          style(item, latest);
        };
        const finish = (touch: PointerEvent) => {
          item.removeEventListener("pointermove", move);
          item.removeEventListener("pointerup", finish);
          item.removeEventListener("pointercancel", finish);
          if (moved && touch.type === "pointerup" && grid.commit) {
            const x = Math.max(0, latest.l);
            const y = Math.max(0, latest.t);
            const from = logicalPoint(x, y);
            grid.commit(
              picture.id,
              "to" in start
                ? {
                    from,
                    to: logicalPoint(x + latest.width, y + latest.height),
                  }
                : { from, width: latest.width, height: latest.height },
            );
          }
          refresh();
        };
        item.addEventListener("pointermove", move);
        item.addEventListener("pointerup", finish);
        item.addEventListener("pointercancel", finish);
      });
    });
  }
  refresh();
  return refresh;
};
