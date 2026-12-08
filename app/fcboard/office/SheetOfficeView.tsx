import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SSF, utils } from "xlsx";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import spreadsheetScript from "x-data-spreadsheet/dist/xspreadsheet.js?url";
import spreadsheetZh from "x-data-spreadsheet/dist/locale/zh-cn.js?url";
import spreadsheetCss from "x-data-spreadsheet/dist/xspreadsheet.css?inline";

import { cellRange } from "../officeSheetLayout";
import { mountSheetMedia } from "../sheetMediaLayer";
import { workbookFormat, workbookSaveFormats } from "../officeSheets";

import officeSheetCss from "./spreadsheet.css?inline";
import linkIcon from "./office-icons/spreadsheet/link.svg?url";
import saveIcon from "./office-icons/editor/save.svg?url";
import saveAsIcon from "./office-icons/editor/save-as.svg?url";

import { OfficeControlIcon } from "./OfficeControlIcon";
import { officeEditorIcon } from "./officeEditorIcons";

import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import type { SheetData } from "x-data-spreadsheet";

import type {
  EditableSheetData,
  SheetLink,
  WorksheetFilter,
} from "../officeSheetLayout";
import type {
  OfficeCellStyle,
  OfficeSheet,
  WorkbookSaveFormat,
} from "../officeSheets";

export type SheetCell = { row: number; column: number };
type SpreadsheetToolbarItem = {
  el: HTMLElement;
  constructor: new (element: HTMLElement) => SpreadsheetToolbarItem;
};
type SpreadsheetToolbarAction = { el: SpreadsheetToolbarItem };

type SheetEngine = ReturnType<Window["x_spreadsheet"]> & {
  reRender: () => void;
  sheet: {
    undo: () => void;
    redo: () => void;
    contextMenu: { hide: () => void };
    loadData: (data: EditableSheetData) => void;
    table: {
      render: () => void;
      draw: {
        fillText: (value: string | number, x: number, y: number) => void;
      };
    };
    selector: { set: (row: number, column: number, update: boolean) => void };
    toolbar: {
      reset: () => void;
      isHide: boolean;
      el: SpreadsheetToolbarItem;
      moreEl: { hide: () => void };
      btns: SpreadsheetToolbarItem;
      items: (SpreadsheetToolbarItem | SpreadsheetToolbarAction[])[];
      clearformatEl: SpreadsheetToolbarAction;
      formatEl: SpreadsheetToolbarAction;
      fontEl: SpreadsheetToolbarAction;
      fontSizeEl: SpreadsheetToolbarAction;
      boldEl: SpreadsheetToolbarAction;
      italicEl: SpreadsheetToolbarAction;
      underlineEl: SpreadsheetToolbarAction;
      strikeEl: SpreadsheetToolbarAction;
    };
    getTableOffset: () => {
      left: number;
      top: number;
      width: number;
      height: number;
    };
    verticalScrollbar: { move: (position: { top: number }) => void };
    horizontalScrollbar: { move: (position: { left: number }) => void };
    data: {
      selector: { ri: number; ci: number };
      settings: { showToolbar: boolean; mode: "read" | "edit" };
      cols: { len: number };
      getSelectedCell: () => { text?: string } | null;
      getCell: (row: number, column: number) => { text?: string } | null;
      getCellStyleOrDefault: (row: number, column: number) => OfficeCellStyle;
      getData: () => EditableSheetData;
      links?: EditableSheetData["links"];
      pictureAnchors?: EditableSheetData["pictureAnchors"];
      history: { add: (before: EditableSheetData) => void };
      rows: {
        len: number;
        getCell: (row: number, column: number) => { text?: string } | null;
      };
      autoFilter: {
        clear: () => void;
        setData: (filter: WorksheetFilter) => void;
      };
      setAutoFilter: (
        column: number,
        order: string,
        operation: string,
        values: string[],
      ) => void;
      resetAutoFilter: () => void;
      exceptRowSet: Set<number>;
      sortedRowMap: Map<number, number>;
      unsortedRowMap: Map<number, number>;
      setSelectedCellText: (value: string, state: "input") => void;
      getSelectedRect: () => {
        l: number;
        t: number;
        left: number;
        top: number;
        width: number;
        height: number;
      };
      freezeTotalHeight: () => number;
      getRect: (range: {
        sri: number;
        eri: number;
        sci: number;
        eci: number;
      }) => ReturnType<SheetEngine["sheet"]["data"]["getSelectedRect"]>;
      freezeTotalWidth: () => number;
    };
  };
};

const cellName = ({ row, column }: SheetCell) => {
  let letters = "";
  for (
    let index = column + 1;
    index > 0;
    index = Math.floor((index - 1) / 26)
  ) {
    letters = String.fromCharCode(65 + ((index - 1) % 26)) + letters;
  }
  return `${letters}${row + 1}`;
};

const parseCell = (value: string): SheetCell | undefined => {
  const match = value
    .trim()
    .toUpperCase()
    .match(/^([A-Z]{1,3})([1-9][0-9]{0,6})$/);
  if (!match) {
    return;
  }
  const row = Number(match[2]) - 1;
  const column =
    Array.from(match[1]).reduce(
      (index, letter) => index * 26 + letter.charCodeAt(0) - 64,
      0,
    ) - 1;
  return row < 1048576 && column < 16384 ? { row, column } : undefined;
};

const parseSheetLink = (value: string) => {
  if (/^https?:\/\/|^mailto:/i.test(value)) {
    try {
      return { url: new URL(value).href };
    } catch {
      return;
    }
  }
  const match =
    /^#?(?:'((?:[^']|'')+)'|([^!]+))!(\$?[A-Z]{1,3}\$?[1-9]\d{0,6})$/i.exec(
      value,
    );
  const cell = match && parseCell(match[3].replace(/\$/g, ""));
  if (match && cell) {
    return { sheet: (match[1] || match[2]).replace(/''/g, "'"), cell };
  }
};

const selectedLink = (pane: SheetEngine, start: number) => {
  const { data } = pane.sheet;
  const { ri, ci } = data.selector;
  const row = start + (data.unsortedRowMap.get(ri) ?? ri);
  const reference = cellName({ row, column: ci });
  const ref =
    Object.keys(data.links || {}).find((range) => {
      const span = cellRange(range);
      const first = span && parseCell(`${span.firstColumn}1`);
      const last = span && parseCell(`${span.lastColumn}1`);
      return (
        span &&
        first &&
        last &&
        span.start <= row &&
        row <= span.end &&
        first.column <= ci &&
        ci <= last.column
      );
    }) || reference;
  return {
    ref,
    link: data.links?.[ref],
    text: data.getSelectedCell()?.text || "",
  };
};

const updateFilteredRows = (data: SheetEngine["sheet"]["data"]) => {
  const filter = data.getData().autofilter;
  const range = filter?.ref && cellRange(filter.ref);
  data.exceptRowSet = new Set();
  data.sortedRowMap = new Map();
  data.unsortedRowMap = new Map();
  if (!range) {
    return;
  }
  const candidates: number[] = [];
  const text = (row: number, column: number) =>
    String(data.rows.getCell(row, column)?.text ?? "");
  for (let row = range.start + 1; row <= range.end; row++) {
    if (
      filter?.filters?.some(
        (rule) =>
          rule.operator === "in" && !rule.value.includes(text(row, rule.ci)),
      )
    ) {
      data.exceptRowSet.add(row);
    } else {
      candidates.push(row);
    }
  }
  const sort = filter?.sort;
  if (sort) {
    const sorted = [...candidates].sort((left, right) => {
      const a = text(left, sort.ci).trim();
      const b = text(right, sort.ci).trim();
      if (!a || !b) {
        return Number(!a) - Number(!b);
      }
      const order = sort.order === "desc" ? -1 : 1;
      const first = Number(a);
      const second = Number(b);
      return (
        order *
        (Number.isFinite(first) && Number.isFinite(second)
          ? first - second
          : a.localeCompare(b, undefined, {
              numeric: true,
              sensitivity: "base",
            }))
      );
    });
    candidates.forEach((row, index) =>
      data.sortedRowMap.set(row, sorted[index]),
    );
    data.unsortedRowMap = data.sortedRowMap;
  }
};

const selectSheetCell = (pane: SheetEngine, row: number, column: number) => {
  const { data, selector, toolbar, verticalScrollbar, horizontalScrollbar } =
    pane.sheet;
  selector.set(row, column, true);
  toolbar.reset();
  const rect = data.getSelectedRect();
  const viewport = pane.sheet.getTableOffset();
  const frozenWidth = data.freezeTotalWidth();
  const frozenHeight = data.freezeTotalHeight();
  if (rect.left + rect.width > viewport.width || rect.left < frozenWidth) {
    horizontalScrollbar.move({ left: Math.max(0, rect.l - frozenWidth - 1) });
  }
  if (rect.top + rect.height > viewport.height || rect.top < frozenHeight) {
    verticalScrollbar.move({ top: Math.max(0, rect.t - frozenHeight - 1) });
  }
  pane.reRender();
};

const displayedRow = (pane: SheetEngine, source: number) => {
  for (const [row, dataRow] of pane.sheet.data.sortedRowMap) {
    if (dataRow === source) {
      return row;
    }
  }
  return source;
};

const iconFiles = import.meta.glob<string>("./office-icons/spreadsheet/*.svg", {
  eager: true,
  import: "default",
  query: "?url",
});
const iconStyles = Object.entries(iconFiles)
  .map(([path, url]) => {
    const name = path
      .split("/")
      .pop()!
      .replace(/\.svg$/, "");
    // A standalone SVG fills the icon slot; the engine positions its sprite
    // with negative offsets and a fixed atlas size.
    return `.x-spreadsheet-icon .x-spreadsheet-icon-img.${name} {
      inset: 0; width: 100%; height: 100%;
      background: url("${url}") center / contain no-repeat;
    }`;
  })
  .join("\n");

const sheetContextMenu = (root: HTMLElement) => {
  const menu = root.querySelector(".x-spreadsheet-contextmenu");
  const items = menu?.querySelectorAll<HTMLElement>(".x-spreadsheet-item");
  // The installed spreadsheet engine builds its context menu in this order.
  const glyphs = [
    "copy",
    "cut",
    "clippy",
    "symbol-numeric",
    "paintcan",
    null,
    "insert",
    "insert",
    null,
    "trash",
    "trash",
    "clear-all",
    "eye-closed",
    null,
    "checklist",
    null,
    false,
    false,
    false,
    "edit",
    "lock",
  ] as const;
  const mark = (item: HTMLElement, url: string) => {
    const icon = root.ownerDocument.createElement("span");
    icon.className = "fc-sheet-menu-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.style.maskImage = `url("${url}")`;
    icon.style.setProperty("-webkit-mask-image", `url("${url}")`);
    item.prepend(icon);
    item.setAttribute("role", "menuitem");
  };
  if (items?.length === glyphs.length) {
    menu?.setAttribute("role", "menu");
    items.forEach((item, index) => {
      const glyph = glyphs[index];
      if (glyph === false) {
        item.remove();
      } else if (glyph) {
        mark(item, officeEditorIcon(glyph));
        item.tabIndex = 0;
        item.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            item.click();
          }
        });
      } else {
        item.setAttribute("role", "separator");
      }
    });
  }
  return { menu, validation: items?.[14] ?? null, mark };
};

const mountSaveCommands = (
  tool: SheetEngine["sheet"]["toolbar"],
  save: () => void,
  saveAs: () => void,
) => {
  const doc = tool.btns.el.ownerDocument;
  const actions = [
    [t("buttons.save"), saveIcon, save],
    [t("buttons.saveAs"), saveAsIcon, saveAs],
  ] as const;
  const buttons = actions.map(([label, icon, run]) => {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "x-spreadsheet-toolbar-btn";
    button.dataset.officeSave = "true";
    button.title = label;
    button.setAttribute("aria-label", label);
    const glyph = doc.createElement("span");
    glyph.style.maskImage = `url("${icon}")`;
    glyph.style.setProperty("-webkit-mask-image", `url("${icon}")`);
    button.append(glyph);
    button.addEventListener("click", run);
    return new tool.btns.constructor(button);
  });
  const group = tool.items.find(
    (item): item is SpreadsheetToolbarAction[] =>
      Array.isArray(item) && item.includes(tool.clearformatEl),
  );
  const print = group?.findIndex(({ el }) =>
    el.el.querySelector(".x-spreadsheet-icon-img.print"),
  );
  if (group && print !== undefined && print >= 0) {
    const [removed] = group.splice(print, 1);
    removed.el.el.remove();
  }
  group?.splice(
    group.indexOf(tool.clearformatEl) + 1,
    0,
    ...buttons.map((el) => ({ el })),
  );
  tool.clearformatEl.el.el.after(...buttons.map(({ el }) => el));
  for (const [drop, name] of [
    [tool.formatEl, "format"],
    [tool.fontEl, "font"],
    [tool.fontSizeEl, "size"],
  ] as const) {
    drop.el.el
      .closest(".x-spreadsheet-toolbar-btn")
      ?.classList.add(`fc-sheet-style-${name}`);
  }
};

export const SheetOfficeView = ({
  page,
  dark,
  themeButton,
  requestedCell,
  supportsLinks,
  onNavigateCell,
  onSheetEdge,
  onOpenLink,
  onFind,
  onFocus,
  onChange,
  onSave,
  onActivity,
  onError,
}: {
  page: OfficeSheet;
  dark: boolean;
  themeButton: ReactNode;
  requestedCell?: SheetCell;
  supportsLinks: boolean;
  onSheetEdge: (direction: -1 | 1, column: number) => void;
  onNavigateCell: (cell: SheetCell, sheet?: string) => void;
  onOpenLink: (url: string) => void;
  onFind: (replace: boolean) => void;
  onFocus: () => void;
  onChange: (data: EditableSheetData) => void;
  onSave: (target?: WorkbookSaveFormat) => void;
  onActivity: () => void;
  onError: (error: unknown) => void;
}) => {
  const { langCode } = useI18n();
  const frame = useRef<HTMLIFrameElement>(null);
  const engine = useRef<SheetEngine | undefined>(undefined);
  const draft = useRef<EditableSheetData | undefined>(undefined);
  const [ready, setReady] = useState(false);
  const [frameDocument, setFrameDocument] = useState<Document>();
  const [editing, setEditing] = useState(false);
  const [zoom, setZoom] = useState(100);
  const canEdit = !page.protected || !!page.unlocked?.length;
  const [failed, setFailed] = useState(false);
  const [formulaHost, setFormulaHost] = useState<HTMLDivElement>();
  const [toolsHost, setToolsHost] = useState<HTMLDivElement>();
  const [address, setAddress] = useState(
    cellName({ row: page.start, column: 0 }),
  );
  const [formulaEditable, setFormulaEditable] = useState(!page.protected);
  const [saveFormat, setSaveFormat] = useState<WorkbookSaveFormat>();
  const [formula, setFormula] = useState("");
  const [activeCell, setActiveCell] = useState({ row: page.start, column: 0 });
  const [linkEditor, setLinkEditor] = useState<{
    ref: string;
    target: string;
    text: string;
    tooltip: string;
    editable: boolean;
  }>();
  const [linkError, setLinkError] = useState(false);
  const commitLink = useRef<
    | ((ref: string, link: SheetLink | undefined, text: string) => void)
    | undefined
  >(undefined);
  const callbacks = useRef({
    page,
    requestedCell,
    onSheetEdge,
    onFind,
    onFocus,
    onChange,
    onSave,
    onActivity,
    onError,
    dark,
  });
  callbacks.current = {
    page,
    requestedCell,
    onSheetEdge,
    onFind,
    onFocus,
    onChange,
    onSave,
    onActivity,
    onError,
    dark,
  };
  const syncCell = useCallback((pane: SheetEngine) => {
    const { ri, ci } = pane.sheet.data.selector;
    const cell = {
      row:
        callbacks.current.page.start +
        Math.max(0, pane.sheet.data.sortedRowMap.get(ri) ?? ri),
      column: Math.max(0, ci),
    };
    setActiveCell(cell);
    setAddress(cellName(cell));
    setFormula(pane.sheet.data.getSelectedCell()?.text || "");
    const current = callbacks.current.page;
    setFormulaEditable(
      !current.protected ||
        !!current.unlocked?.some(
          ({ row, column }) => row === cell.row && column === ci,
        ),
    );
  }, []);
  useEffect(() => {
    const pane = engine.current;
    if (
      pane &&
      ready &&
      requestedCell &&
      requestedCell.row >= page.start &&
      requestedCell.row <= page.end &&
      requestedCell.column < pane.sheet.data.cols.len
    ) {
      selectSheetCell(
        pane,
        displayedRow(pane, requestedCell.row - page.start),
        requestedCell.column,
      );
      syncCell(pane);
    }
  }, [page.start, page.end, ready, requestedCell, syncCell]);
  useEffect(() => {
    const root = frame.current?.contentDocument?.documentElement;
    if (root) {
      root.toggleAttribute("data-dark", dark);
    }
  }, [dark]);
  const navigateAddress = () => {
    const pane = engine.current;
    const cell = parseCell(address);
    if (!pane || !cell) {
      setAddress(cellName(activeCell));
      return;
    }
    if (cell.row === activeCell.row && cell.column === activeCell.column) {
      setAddress(cellName(activeCell));
      return;
    }
    if (
      cell.row < page.start ||
      cell.row > page.end ||
      cell.column >= pane.sheet.data.cols.len
    ) {
      onNavigateCell(cell);
      setAddress(cellName(activeCell));
      return;
    }
    selectSheetCell(
      pane,
      displayedRow(pane, cell.row - page.start),
      cell.column,
    );
    syncCell(pane);
  };
  const commitFormula = () => {
    const pane = engine.current;
    if (
      !pane ||
      !editing ||
      !formulaEditable ||
      formula === (pane.sheet.data.getSelectedCell()?.text || "")
    ) {
      return;
    }
    const data = pane.sheet.data;
    data.history.add(data.getData());
    data.setSelectedCellText(formula, "input");
    pane.sheet.toolbar.reset();
    pane.reRender();
    syncCell(pane);
  };
  const onBarKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>,
    apply: () => void,
  ) => {
    event.stopPropagation();
    const key = event.key.toLowerCase();
    if (key === "enter") {
      event.preventDefault();
      apply();
    } else if (
      (event.ctrlKey || event.metaKey) &&
      (key === "f" || key === "h")
    ) {
      event.preventDefault();
      onFind(key === "h");
    }
  };
  useEffect(() => {
    setReady(false);
    setFailed(false);
    setFormulaHost(undefined);
    setToolsHost(undefined);
    const node = frame.current;
    if (!node || !frameDocument || node.contentDocument !== frameDocument) {
      return;
    }
    const doc = frameDocument;
    const win = node.contentWindow;
    if (!doc || !win) {
      return;
    }
    let disposed = false;
    const script = (url: string) =>
      new Promise<void>((resolve, reject) => {
        const tag = doc.createElement("script");
        tag.src = url;
        tag.onload = () => resolve();
        tag.onerror = () =>
          reject(new Error(t("fcboard.this_file_has_no_displayable_pages")));
        doc.head.append(tag);
      });
    const style = doc.createElement("style");
    style.textContent = spreadsheetCss + officeSheetCss + iconStyles;
    doc.head.replaceChildren(style);
    const root = doc.createElement("div");
    doc.body.replaceChildren(root);
    const activity = () => callbacks.current.onActivity();
    const focus = () => callbacks.current.onFocus();
    const keepMenusVisible = (event: Event) => {
      if (
        !(event.target as Element | null)?.closest?.(".x-spreadsheet-toolbar")
      ) {
        return;
      }
      win.requestAnimationFrame(() => {
        doc
          .querySelectorAll<HTMLElement>(
            ".x-spreadsheet-toolbar .x-spreadsheet-dropdown-content, .fc-sheet-mode-options",
          )
          .forEach((menu) => {
            const box = menu.getBoundingClientRect();
            const trigger =
              menu.previousElementSibling?.getBoundingClientRect();
            if (!box.width || !box.height || !trigger) {
              return;
            }
            menu.style.left = `${Math.max(
              8,
              Math.min(trigger.left, win.innerWidth - box.width - 8),
            )}px`;
            menu.style.top = `${trigger.bottom + 4}px`;
            menu.style.maxHeight = `${Math.max(
              0,
              win.innerHeight - trigger.bottom - 12,
            )}px`;
          });
      });
    };
    const keys = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey) {
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        if (event.shiftKey) {
          setSaveFormat("xlsx");
        } else {
          callbacks.current.onSave();
        }
      } else if (key === "f" || key === "h") {
        event.preventDefault();
        callbacks.current.onFind(
          key === "h" && engine.current?.sheet.data.settings.mode === "edit",
        );
      }
    };
    doc.addEventListener("pointerdown", focus, true);
    doc.addEventListener("scroll", activity, true);
    doc.addEventListener("scroll", keepMenusVisible, true);
    doc.addEventListener("keydown", keys, true);
    doc.addEventListener("click", keepMenusVisible);
    doc.documentElement.toggleAttribute("data-dark", callbacks.current.dark);
    void (async () => {
      await script(spreadsheetScript);
      if (disposed) {
        return;
      }
      if (langCode.startsWith("zh")) {
        await script(spreadsheetZh);
        if (disposed) {
          return;
        }
        const translate = win.x_spreadsheet as typeof win.x_spreadsheet & {
          locale: (value: string) => void;
        };
        translate.locale("zh-cn");
      }
      const { data, start, end, visuals } = callbacks.current.page;
      const requested = callbacks.current.requestedCell;
      const loaded = structuredClone(draft.current ?? data);
      // The Office Viewer grid stores the span both in the range list and on
      // its anchor cell. The upstream canvas uses the latter to size the cell.
      const rows = (loaded.rows ??= {});
      for (const row of Object.values(rows)) {
        for (const cell of Object.values(row?.cells ?? {})) {
          delete cell.merge;
        }
      }
      const mergedColumns = (loaded.merges ?? []).map((ref) => {
        const { s, e } = utils.decode_range(ref);
        const row = (rows[s.r] ??= { cells: {} });
        const cell = (row.cells[s.c] ??= { text: "" });
        cell.merge = [e.r - s.r, e.c - s.c];
        return e.c;
      });
      const columns = Object.values(rows).flatMap((row) =>
        Object.keys(row?.cells || {}).map(Number),
      );
      const count = [
        ...columns,
        ...mergedColumns,
        ...(visuals?.pictures.map(({ anchor }) =>
          "to" in anchor
            ? Math.max(anchor.from.column, anchor.to.column)
            : anchor.from.column,
        ) || []),
        ...Object.keys(loaded.cols || {})
          .filter((key) => /^\d+$/.test(key))
          .map(Number),
      ].reduce((length, column) => Math.max(length, column + 1), 26);
      const len = Math.max(
        count,
        loaded.cols?.len || 0,
        (requested?.column ?? 0) + 1,
      );
      const current = callbacks.current.page;
      const unlocked = new Set(
        current.unlocked?.map(
          ({ row, column }) => `${row - current.start}:${column}`,
        ),
      );
      if (current.protected) {
        for (const [row, item] of Object.entries(loaded.rows || {})) {
          for (const [column, cell] of Object.entries(item?.cells || {})) {
            Object.assign(cell, { editable: unlocked.has(`${row}:${column}`) });
          }
        }
      }
      loaded.cols = { ...loaded.cols, len };
      const pane = win.x_spreadsheet(root, {
        showBottomBar: false,
        // Keep the bundled toolbar from moving controls into its overflow menu.
        showToolbar: false,
        showContextmenu: true,
        mode: "read",
        row: { len: Math.max(26, end - start + 1), height: 25 },
        col: { len, width: 100, indexWidth: 60, minWidth: 60 },
        view: {
          height: () => Math.max(1, win.innerHeight - 36),
          width: () => win.innerWidth,
        },
      }) as SheetEngine;
      pane.sheet.data.settings.showToolbar = true;
      pane.sheet.toolbar.isHide = false;
      pane.sheet.toolbar.el.el.style.display = "";
      pane.sheet.toolbar.moreEl.hide();
      mountSaveCommands(
        pane.sheet.toolbar,
        () => callbacks.current.onSave(),
        () => setSaveFormat("xlsx"),
      );
      const toolbar = root.querySelector(".x-spreadsheet-toolbar");
      if (toolbar) {
        const formulaMount = doc.createElement("div");
        formulaMount.className = "fc-sheet-formula-host";
        toolbar.after(formulaMount);
        setFormulaHost(formulaMount);
        const toolsMount = doc.createElement("div");
        toolsMount.className = "fc-sheet-tools";
        pane.sheet.toolbar.btns.el.append(toolsMount);
        setToolsHost(toolsMount);
      }
      engine.current = pane;
      const grid = root.querySelector(".x-spreadsheet-overlayer");
      const vertical = root.querySelector<HTMLElement>(
        ".x-spreadsheet-scrollbar.vertical",
      );
      const horizontal = root.querySelector<HTMLElement>(
        ".x-spreadsheet-scrollbar.horizontal",
      );
      const atEdge = (direction: -1 | 1) =>
        !vertical ||
        (direction === -1
          ? vertical.scrollTop <= 1
          : vertical.scrollHeight -
              vertical.clientHeight -
              vertical.scrollTop <=
            1);
      const nextSection = (direction: -1 | 1) => {
        callbacks.current.onSheetEdge(
          direction,
          Math.max(0, pane.sheet.data.selector.ci),
        );
      };
      grid?.addEventListener(
        "mousewheel",
        (event) => {
          event.preventDefault();
          event.stopImmediatePropagation();
        },
        { capture: true, passive: false },
      );
      let lastWheel = -Infinity;
      grid?.addEventListener(
        "wheel",
        (event) => {
          const wheel = event as WheelEvent;
          if (wheel.ctrlKey || wheel.metaKey || wheel.defaultPrevented) {
            return;
          }
          wheel.preventDefault();
          wheel.stopImmediatePropagation();
          const unit =
            wheel.deltaMode === 1
              ? 25
              : wheel.deltaMode === 2
              ? win.innerHeight
              : 1;
          const x = (wheel.shiftKey ? wheel.deltaY : wheel.deltaX) * unit;
          const y = (wheel.shiftKey ? 0 : wheel.deltaY) * unit;
          const now = performance.now();
          const fresh = now - lastWheel > 200;
          lastWheel = now;
          if (fresh && Math.abs(y) > Math.abs(x) && atEdge(y < 0 ? -1 : 1)) {
            nextSection(y < 0 ? -1 : 1);
            return;
          }
          pane.sheet.verticalScrollbar.move({
            top: (vertical?.scrollTop ?? 0) + y,
          });
          pane.sheet.horizontalScrollbar.move({
            left: (horizontal?.scrollLeft ?? 0) + x,
          });
          activity();
        },
        { capture: true, passive: false },
      );
      let touch:
        | {
            x: number;
            y: number;
            top: boolean;
            bottom: boolean;
            lastX: number;
            lastY: number;
            moved: boolean;
          }
        | undefined;
      grid?.addEventListener(
        "touchstart",
        (event) => {
          const points = (event as TouchEvent).touches;
          if (
            points.length !== 1 ||
            (event.target as Element)?.closest(
              "input,textarea,[contenteditable]",
            )
          ) {
            touch = undefined;
            return;
          }
          const { clientX: x, clientY: y } = points[0];
          touch = {
            x,
            y,
            lastX: x,
            lastY: y,
            top: atEdge(-1),
            bottom: atEdge(1),
            moved: false,
          };
        },
        { capture: true, passive: true },
      );
      grid?.addEventListener(
        "touchmove",
        (event) => {
          const points = (event as TouchEvent).touches;
          if (!touch || points.length !== 1) {
            return;
          }
          event.stopImmediatePropagation();
          const { clientX, clientY } = points[0];
          if (
            !touch.moved &&
            Math.hypot(clientX - touch.x, clientY - touch.y) < 5
          ) {
            return;
          }
          touch.moved = true;
          event.preventDefault();
          pane.sheet.horizontalScrollbar.move({
            left: (horizontal?.scrollLeft ?? 0) + touch.lastX - clientX,
          });
          pane.sheet.verticalScrollbar.move({
            top: (vertical?.scrollTop ?? 0) + touch.lastY - clientY,
          });
          touch.lastX = clientX;
          touch.lastY = clientY;
          activity();
        },
        { capture: true, passive: false },
      );
      grid?.addEventListener(
        "touchend",
        () => {
          const gesture = touch;
          touch = undefined;
          if (!gesture?.moved) {
            return;
          }
          const distance = gesture.y - gesture.lastY;
          if (
            Math.abs(distance) >= 32 &&
            Math.abs(distance) > Math.abs(gesture.x - gesture.lastX) &&
            (distance < 0 ? gesture.top : gesture.bottom)
          ) {
            nextSection(distance < 0 ? -1 : 1);
          }
        },
        { passive: true },
      );
      grid?.addEventListener("touchcancel", () => {
        touch = undefined;
      });
      if (start) {
        const draw = pane.sheet.table.draw;
        const label = draw.fillText.bind(draw);
        draw.fillText = (value, x, y) =>
          label(typeof value === "number" ? value + start : value, x, y);
      }
      pane.loadData(loaded);
      const proxy = pane.sheet.data;
      const getData = proxy.getData.bind(proxy);
      proxy.getData = () => ({
        ...getData(),
        links: proxy.links ?? {},
        pictureAnchors: proxy.pictureAnchors ?? {},
      });
      const table = pane.sheet.table;
      const render = table.render.bind(table);
      const getCell = proxy.getCell.bind(proxy);
      const getStyle = proxy.getCellStyleOrDefault.bind(proxy);
      let drawing = false;
      let formatted = false;
      let renderPictures: (() => void) | undefined;
      table.render = () => {
        drawing = true;
        try {
          render();
        } finally {
          drawing = false;
          formatted = false;
        }
        renderPictures?.();
      };
      proxy.getCell = (row, column) => {
        const value = getCell(row, column);
        if (!drawing) {
          return value;
        }
        formatted = false;
        if (
          !value?.text ||
          !/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value.text)
        ) {
          return value;
        }
        const format = workbookFormat(getStyle(row, column));
        if (!format || format === 49) {
          return value;
        }
        try {
          const text: string = SSF.format(format, Number(value.text));
          formatted = true;
          return { ...value, text };
        } catch {
          return value;
        }
      };
      proxy.getCellStyleOrDefault = (row, column) => {
        const style = getStyle(row, column);
        return drawing && formatted ? { ...style, format: "normal" } : style;
      };
      proxy.resetAutoFilter = () => updateFilteredRows(proxy);
      const loadFilter = proxy.autoFilter.setData.bind(proxy.autoFilter);
      proxy.autoFilter.setData = (filter) => {
        proxy.autoFilter.clear();
        if (filter?.ref) {
          loadFilter({ ...filter, filters: filter.filters || [] });
        }
        proxy.resetAutoFilter();
      };
      proxy.resetAutoFilter();
      pane.reRender();
      let committed = structuredClone(pane.sheet.data.getData());
      const change = (updated: SheetData) => {
        if (proxy.settings.mode === "read") {
          const { ri, ci } = proxy.selector;
          pane.sheet.loadData(structuredClone(committed));
          if (ri >= 0 && ci >= 0) {
            selectSheetCell(pane, ri, ci);
          }
          return;
        }
        const next = structuredClone(updated) as EditableSheetData;
        if (current.protected) {
          const allowed = structuredClone(committed);
          for (const address of unlocked) {
            const [row, column] = address.split(":").map(Number);
            const text = next.rows?.[row]?.cells[column]?.text;
            const previous = allowed.rows?.[row]?.cells[column];
            if (text !== previous?.text) {
              allowed.rows ??= {};
              allowed.rows[row] ??= { cells: {} };
              allowed.rows[row].cells[column] = {
                ...previous,
                text: text ?? "",
              };
            }
          }
          if (JSON.stringify(next) !== JSON.stringify(allowed)) {
            const { ri, ci } = pane.sheet.data.selector;
            pane.sheet.loadData(structuredClone(allowed));
            if (ri >= 0 && ci >= 0) {
              selectSheetCell(pane, ri, ci);
            }
            syncCell(pane);
          }
          committed = allowed;
        } else {
          committed = next;
        }
        draft.current = committed;
        callbacks.current.onChange(structuredClone(committed));
        activity();
      };
      pane.change(change);
      const mediaRoot = root.querySelector<HTMLElement>(".x-spreadsheet-sheet");
      if (visuals && mediaRoot) {
        renderPictures = mountSheetMedia(mediaRoot, visuals, {
          start,
          rows: proxy.rows.len,
          columns: proxy.cols.len,
          cell: (row, column) =>
            proxy.getRect({ sri: row, eri: row, sci: column, eci: column }),
          viewport: () => pane.sheet.getTableOffset(),
          anchor: (id) => proxy.pictureAnchors?.[id],
          commit: current.protected
            ? undefined
            : (id, anchor) => {
                proxy.history.add(proxy.getData());
                proxy.pictureAnchors = {
                  ...proxy.pictureAnchors,
                  [id]: anchor,
                };
                change(proxy.getData());
              },
        });
      }
      const filter = proxy.setAutoFilter.bind(proxy);
      proxy.setAutoFilter = (column, order, operation, values) => {
        proxy.history.add(proxy.getData());
        filter(column, order, operation, values);
        change(proxy.getData());
      };
      for (const kind of ["undo", "redo"] as const) {
        const operation = pane.sheet[kind].bind(pane.sheet);
        pane.sheet[kind] = () => {
          operation();
          change(proxy.getData());
          syncCell(pane);
        };
      }
      const context = sheetContextMenu(root);
      if (supportsLinks) {
        const enter = () => {
          const { ri, ci } = proxy.selector;
          if (ri < 0 || ci < 0) {
            return;
          }
          const { ref, link, text } = selectedLink(pane, start);
          const editable = !current.protected && proxy.settings.mode === "edit";
          if (!editable && !link) {
            return;
          }
          pane.sheet.contextMenu.hide();
          setLinkError(false);
          setLinkEditor({
            ref,
            text,
            target: link?.target || "",
            tooltip: link?.tooltip || "",
            editable,
          });
        };
        const item = doc.createElement("button");
        item.type = "button";
        item.dataset.fcHyperlink = "true";
        item.className = "x-spreadsheet-item";
        item.textContent = t("labels.link.label");
        context.mark(item, linkIcon);
        item.addEventListener("click", enter);
        context.menu?.insertBefore(item, context.validation);
        if (current.protected) {
          doc.addEventListener("contextmenu", (event) => {
            const { link } = selectedLink(pane, start);
            if (link) {
              event.preventDefault();
              enter();
            }
          });
        }
        commitLink.current = (ref, link, text) => {
          if (current.protected || proxy.settings.mode !== "edit") {
            return;
          }
          proxy.history.add(proxy.getData());
          const links = { ...proxy.links };
          if (link) {
            links[ref] = link;
          } else {
            delete links[ref];
          }
          proxy.links = links;
          if (text !== (proxy.getSelectedCell()?.text || "")) {
            proxy.setSelectedCellText(text, "input");
          } else {
            change(proxy.getData());
          }
          pane.reRender();
          syncCell(pane);
        };
      }
      pane.on("cell-selected", () => syncCell(pane));
      pane.on("cells-selected", () => syncCell(pane));
      pane.on("cell-edited", () => syncCell(pane));
      if (requested && requested.row >= start && requested.row <= end) {
        selectSheetCell(
          pane,
          displayedRow(pane, requested.row - start),
          requested.column,
        );
      }
      syncCell(pane);
      setReady(true);
      activity();
    })().catch((error) => {
      if (!disposed) {
        setFailed(true);
        callbacks.current.onError(error);
      }
    });
    return () => {
      disposed = true;
      engine.current = undefined;
      commitLink.current = undefined;
      doc.removeEventListener("pointerdown", focus, true);
      doc.removeEventListener("scroll", activity, true);
      doc.removeEventListener("scroll", keepMenusVisible, true);
      doc.removeEventListener("keydown", keys, true);
      doc.removeEventListener("click", keepMenusVisible);
    };
  }, [frameDocument, langCode, supportsLinks, syncCell]);
  useEffect(() => {
    const pane = engine.current;
    if (pane && ready) {
      const writable = editing && canEdit;
      frameDocument?.documentElement.toggleAttribute(
        "data-sheet-viewing",
        !writable,
      );
      pane.sheet.data.settings.mode = writable ? "edit" : "read";
      pane.sheet.toolbar.reset();
    }
  }, [canEdit, editing, frameDocument, ready]);
  return (
    <div className="fc-sheet-office">
      {saveFormat && (
        <form
          className="fc-document-find fc-sheet-link"
          aria-label={t("buttons.saveAs")}
          onSubmit={(event) => {
            event.preventDefault();
            onSave(saveFormat);
            setSaveFormat(undefined);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setSaveFormat(undefined);
            }
          }}
        >
          <label>
            {t("fcboard.office_workbook_format")}
            <select
              autoFocus
              value={saveFormat}
              onChange={(event) => {
                const format = workbookSaveFormats.find(
                  (type) => type === event.target.value,
                );
                if (format) {
                  setSaveFormat(format);
                }
              }}
            >
              {workbookSaveFormats.map((type) => (
                <option key={type} value={type}>
                  {type.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          <div className="fc-sheet-link-actions">
            <button type="submit">{t("buttons.save")}</button>
            <button type="button" onClick={() => setSaveFormat(undefined)}>
              {t("buttons.cancel")}
            </button>
          </div>
        </form>
      )}
      {linkEditor && (
        <form
          className="fc-document-find fc-sheet-link"
          aria-label={t("labels.link.label")}
          onSubmit={(event) => {
            event.preventDefault();
            const target = linkEditor.target.trim();
            const parsed = target && parseSheetLink(target);
            if (target && !parsed) {
              setLinkError(true);
              return;
            }
            if (linkEditor.editable) {
              const destination =
                parsed && "sheet" in parsed
                  ? `#${target.replace(/^#/, "")}`
                  : target;
              commitLink.current?.(
                linkEditor.ref,
                target
                  ? {
                      target: destination,
                      tooltip: linkEditor.tooltip.trim() || undefined,
                    }
                  : undefined,
                linkEditor.text || target,
              );
            }
            setLinkEditor(undefined);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setLinkEditor(undefined);
            }
          }}
        >
          <label>
            {t("toolBar.text")}
            <input
              value={linkEditor.text}
              readOnly={!linkEditor.editable}
              onChange={(event) =>
                setLinkEditor({ ...linkEditor, text: event.target.value })
              }
            />
          </label>
          <label>
            {t("labels.link.label")}
            <input
              autoFocus
              value={linkEditor.target}
              readOnly={!linkEditor.editable}
              aria-invalid={linkError}
              onChange={(event) => {
                setLinkError(false);
                setLinkEditor({ ...linkEditor, target: event.target.value });
              }}
            />
          </label>
          <label>
            {t("fcboard.office_link_tooltip")}
            <input
              value={linkEditor.tooltip}
              readOnly={!linkEditor.editable}
              onChange={(event) =>
                setLinkEditor({ ...linkEditor, tooltip: event.target.value })
              }
            />
          </label>
          <div className="fc-sheet-link-actions">
            {linkEditor.editable && (
              <button type="submit">{t("buttons.save")}</button>
            )}
            {linkEditor.target && (
              <button
                type="button"
                onClick={() => {
                  const destination = parseSheetLink(linkEditor.target.trim());
                  if (!destination) {
                    setLinkError(true);
                    return;
                  }
                  setLinkEditor(undefined);
                  if ("cell" in destination && destination.cell) {
                    onNavigateCell(destination.cell, destination.sheet);
                  } else if (destination.url) {
                    onOpenLink(destination.url);
                  }
                }}
              >
                {t("fcboard.office_open_link")}
              </button>
            )}
            {linkEditor.editable &&
              engine.current?.sheet.data.links?.[linkEditor.ref] && (
                <button
                  type="button"
                  onClick={() => {
                    commitLink.current?.(
                      linkEditor.ref,
                      undefined,
                      linkEditor.text,
                    );
                    setLinkEditor(undefined);
                  }}
                >
                  {t("buttons.remove")}
                </button>
              )}
            <button type="button" onClick={() => setLinkEditor(undefined)}>
              {t("buttons.close")}
            </button>
          </div>
        </form>
      )}
      {formulaHost &&
        createPortal(
          <div
            className="fc-sheet-formula"
            role="group"
            aria-label={t("fcboard.office_formula_bar")}
          >
            <input
              aria-label={t("fcboard.office_cell_address")}
              value={address}
              disabled={!ready}
              spellCheck={false}
              autoComplete="off"
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setAddress(event.target.value)}
              onBlur={navigateAddress}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setAddress(cellName(activeCell));
                } else {
                  onBarKeyDown(event, navigateAddress);
                }
              }}
            />
            <input
              aria-label={t("fcboard.office_cell_formula")}
              value={formula}
              readOnly={!editing || !formulaEditable}
              disabled={!ready}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setFormula(event.target.value)}
              onBlur={commitFormula}
              onKeyDown={(event) => {
                if (event.key === "Escape" && engine.current) {
                  event.stopPropagation();
                  syncCell(engine.current);
                } else {
                  onBarKeyDown(event, commitFormula);
                }
              }}
            />
          </div>,
          formulaHost,
        )}
      <div className="fc-sheet-office-pane" aria-busy={!ready && !failed}>
        {!ready && !failed && (
          <span className="fc-sheet-loading" role="status">
            {t("fcboard.processing")}
          </span>
        )}
        <iframe
          key={langCode}
          ref={frame}
          title={page.name}
          sandbox="allow-same-origin allow-scripts"
          style={{
            width: `${10000 / zoom}%`,
            height: `${10000 / zoom}%`,
            transform: `scale(${zoom / 100})`,
          }}
          srcDoc="<!doctype html><html><head><meta charset='utf-8'></head><body></body></html>"
          onLoad={(event) => {
            setFrameDocument(event.currentTarget.contentDocument ?? undefined);
          }}
        />
        {toolsHost &&
          createPortal(
            <>
              <div className="fc-sheet-zoom">
                <button
                  type="button"
                  aria-label={t("fcboard.zoom_out_document")}
                  title={t("fcboard.zoom_out_document")}
                  disabled={zoom <= 50}
                  onClick={() => setZoom(zoom - 10)}
                >
                  <OfficeControlIcon name="zoomOut" />
                </button>
                <button type="button" onClick={() => setZoom(100)}>
                  {zoom}%
                </button>
                <button
                  type="button"
                  aria-label={t("fcboard.zoom_in_document")}
                  title={t("fcboard.zoom_in_document")}
                  disabled={zoom >= 150}
                  onClick={() => setZoom(zoom + 10)}
                >
                  <OfficeControlIcon name="zoomIn" />
                </button>
              </div>
              <details className="fc-sheet-mode">
                <summary
                  title={t(editing ? "buttons.edit" : "labels.viewMode")}
                >
                  <img
                    src={officeEditorIcon(editing ? "edit" : "eye-closed")}
                    alt=""
                  />
                  <span>{t(editing ? "buttons.edit" : "labels.viewMode")}</span>
                </summary>
                <div className="fc-sheet-mode-options">
                  {([false, true] as const).map((writable) => (
                    <button
                      key={String(writable)}
                      type="button"
                      disabled={!ready || (writable && !canEdit)}
                      aria-pressed={editing === writable}
                      onClick={(event) => {
                        event.currentTarget.closest("details")!.open = false;
                        setEditing(writable);
                      }}
                    >
                      {t(writable ? "buttons.edit" : "labels.viewMode")}
                    </button>
                  ))}
                </div>
              </details>
              <button
                type="button"
                disabled={!ready}
                aria-label={t("fcboard.office_find_replace")}
                title={t("fcboard.office_find_replace")}
                onClick={() => onFind(false)}
              >
                <OfficeControlIcon name="search" />
              </button>
              {themeButton}
            </>,
            toolsHost,
          )}
      </div>
    </div>
  );
};
