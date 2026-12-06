import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";
import {
  chevronLeftIcon,
  chevronRight,
  CloseIcon,
} from "@fcboard/fcboard/components/icons";

import type { DocumentPage, DocumentReader } from "../documentReader";
import type { OfficeSheet } from "../officeSheets";
import type { SheetCell } from "./SheetOfficeView";

type Match = SheetCell & { page: number };

const patternFor = (query: string, matchCase: boolean, wholeCell: boolean) => {
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    wholeCell ? `^(?:${literal})$` : literal,
    matchCase ? "g" : "gi",
  );
};

export const WorkbookFind = ({
  reader,
  pages,
  active,
  edits,
  replaceOpen,
  setReplaceOpen,
  locate,
  apply,
  close,
}: {
  reader: DocumentReader;
  pages: DocumentPage[];
  active: number;
  edits: Map<number, OfficeSheet>;
  replaceOpen: boolean;
  setReplaceOpen: (enabled: boolean) => void;
  locate: (match: Match) => void;
  apply: (pages: Map<number, OfficeSheet>) => void;
  close: () => void;
}) => {
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [wholeCell, setWholeCell] = useState(false);
  const [allSheets, setAllSheets] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  const anchor = useRef<Match | undefined>(undefined);
  const request = useRef<AbortController | undefined>(undefined);

  const reset = () => {
    request.current?.abort();
    anchor.current = undefined;
    setStatus("");
    setFailed(false);
  };
  useEffect(() => () => request.current?.abort(), []);

  const search = async (
    action: "next" | "previous" | "replace" | "replaceAll",
  ) => {
    if (!query || request.current) {
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setFailed(false);
    const snapshot = new Map(edits);
    try {
      const matchExpression = patternFor(query, matchCase, wholeCell);
      const changes = new Map<number, OfficeSheet>();
      let replaced = 0;
      const selectedSheet = pages[active]?.sheet?.name;
      const replace = (index: number, sheet: OfficeSheet, cell: Match) => {
        let edited = changes.get(index);
        if (!edited) {
          edited = {
            ...sheet,
            data: structuredClone(sheet.data),
            original: sheet.original ?? sheet.data,
          };
        }
        const value =
          edited.data.rows?.[cell.row - sheet.start]?.cells[cell.column];
        if (value) {
          const next = value.text.replace(matchExpression, () => replacement);
          if (next !== value.text) {
            value.text = next;
            changes.set(index, edited);
            replaced++;
          }
        }
      };
      const chosen = anchor.current;
      const backward = action === "previous";
      const writing = action === "replace" || action === "replaceAll";
      const candidates = pages.flatMap(({ sheet }, index) =>
        sheet && (allSheets || sheet.name === selectedSheet) ? [index] : [],
      );
      const start = Math.max(0, candidates.indexOf(chosen?.page ?? active));
      const ordered = writing
        ? action === "replace" && chosen
          ? candidates.filter((index) => index === chosen.page)
          : candidates
        : candidates.length
        ? Array.from(
            { length: candidates.length + (chosen ? 1 : 0) },
            (_, offset) =>
              candidates[
                (start + (backward ? -offset : offset) + candidates.length) %
                  candidates.length
              ],
          )
        : [];
      const current = () => {
        controller.signal.throwIfAborted();
        if (
          snapshot.size !== edits.size ||
          [...snapshot].some(([index, page]) => edits.get(index) !== page)
        ) {
          throw new Error(t("fcboard.office_sheet_changed_search_again"));
        }
      };
      for (const [order, index] of ordered.entries()) {
        const page = pages[index];
        const sheet =
          snapshot.get(page.index) ??
          (await reader.render(page.index, undefined, controller.signal)).sheet;
        current();
        if (!sheet) {
          continue;
        }
        const matches: Match[] = [];
        for (const [row, data] of Object.entries(sheet.data.rows || {})) {
          if (!/^\d+$/.test(row) || !data?.cells) {
            continue;
          }
          for (const [column, cell] of Object.entries(data.cells)) {
            matchExpression.lastIndex = 0;
            if (!cell.text || !matchExpression.test(cell.text)) {
              continue;
            }
            const match = {
              page: index,
              row: sheet.start + Number(row),
              column: Number(column),
            };
            if (writing) {
              if (
                action === "replaceAll" ||
                (chosen?.page === index &&
                  chosen.row === match.row &&
                  chosen.column === match.column)
              ) {
                if (
                  !sheet.protected ||
                  sheet.unlocked?.some(
                    ({ row, column }) =>
                      row === match.row && column === match.column,
                  )
                ) {
                  replace(page.index, sheet, match);
                }
              }
            } else {
              matches.push(match);
            }
          }
        }
        if (!writing) {
          const candidates = backward ? matches.reverse() : matches;
          const match = candidates.find((item) => {
            if (!chosen || chosen.page !== item.page || order !== 0) {
              return true;
            }
            const comparison =
              item.row - chosen.row || item.column - chosen.column;
            return backward ? comparison < 0 : comparison > 0;
          });
          if (match) {
            anchor.current = match;
            locate(match);
            setStatus(
              t("fcboard.office_match_location", {
                name: page.sheet!.name,
                row: match.row + 1,
                column: match.column + 1,
              }),
            );
            return;
          }
        }
      }
      current();
      anchor.current = undefined;
      if (changes.size) {
        apply(changes);
        setStatus(t("fcboard.office_cells_replaced", { count: replaced }));
      } else {
        setStatus(t("fcboard.document_no_match"));
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setStatus(failure instanceof Error ? failure.message : String(failure));
        setFailed(true);
      }
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setBusy(false);
      }
    }
  };

  return (
    <form
      className="fc-document-find fc-workbook-find"
      aria-label={t("fcboard.office_find_replace")}
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        void search("next");
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          close();
        }
      }}
    >
      <input
        autoFocus
        aria-label={t("fcboard.search")}
        value={query}
        onChange={(event) => {
          reset();
          setQuery(event.target.value);
        }}
      />
      <button
        type="button"
        aria-label={t("fcboard.document_previous_match")}
        disabled={busy || !query}
        onClick={() => void search("previous")}
      >
        {chevronLeftIcon}
      </button>
      <button
        type="submit"
        aria-label={t("fcboard.document_next_match")}
        disabled={busy || !query}
      >
        {chevronRight}
      </button>
      <button
        type="button"
        aria-expanded={replaceOpen}
        onClick={() => setReplaceOpen(!replaceOpen)}
      >
        {t("fcboard.office_replace")}
      </button>
      <button type="button" aria-label={t("buttons.close")} onClick={close}>
        {CloseIcon}
      </button>
      {replaceOpen && (
        <div className="fc-workbook-replace">
          <input
            aria-label={t("fcboard.office_replacement")}
            value={replacement}
            onChange={(event) => setReplacement(event.target.value)}
          />
          <button
            type="button"
            disabled={busy || !anchor.current}
            onClick={() => void search("replace")}
          >
            {t("fcboard.office_replace_current")}
          </button>
          <button
            type="button"
            disabled={busy || !query}
            onClick={() => void search("replaceAll")}
          >
            {t("fcboard.office_replace_all")}
          </button>
        </div>
      )}
      <div className="fc-document-find-options">
        <label>
          <input
            type="checkbox"
            checked={matchCase}
            onChange={(event) => {
              reset();
              setMatchCase(event.target.checked);
            }}
          />
          {t("fcboard.document_match_case")}
        </label>
        <label>
          <input
            type="checkbox"
            checked={wholeCell}
            onChange={(event) => {
              reset();
              setWholeCell(event.target.checked);
            }}
          />
          {t("fcboard.office_match_cell")}
        </label>
        <label>
          <input
            type="checkbox"
            checked={allSheets}
            onChange={(event) => {
              reset();
              setAllSheets(event.target.checked);
            }}
          />
          {t("fcboard.office_all_sheets")}
        </label>
        <output role={failed ? "alert" : "status"} aria-live="polite">
          {busy ? t("fcboard.processing") : status}
        </output>
      </div>
    </form>
  );
};
