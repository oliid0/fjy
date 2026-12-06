import { useEffect, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";

import { OfficeControlIcon } from "./OfficeControlIcon";
import { PdfZoomMenu } from "./PdfZoomMenu";

import type { ReactNode } from "react";

/** PDF.js viewer toolbar layout. The document reader owns page data and annotations. */
export const PdfToolbar = ({
  page,
  pages,
  ready,
  navigationBlocked,
  sidebarOpen,
  findOpen,
  zoom,
  zoomPreset,
  zoomPercentage,
  go,
  toggleSidebar,
  toggleFind,
  changeZoom,
  selectZoom,
  readingActions,
}: {
  page: number;
  pages: number;
  ready: boolean;
  navigationBlocked: boolean;
  sidebarOpen: boolean;
  findOpen: boolean;
  zoom: number;
  zoomPreset: string;
  zoomPercentage: number;
  go: (page: number) => void;
  toggleSidebar: () => void;
  toggleFind: () => void;
  changeZoom: (zoom: number) => void;
  selectZoom: (preset: string) => void;
  readingActions: ReactNode;
}) => {
  const [pageInput, setPageInput] = useState(String(page + 1));
  useEffect(() => {
    setPageInput(String(page + 1));
  }, [page]);
  return (
    <div
      className="fc-document-toolbar fc-pdf-toolbar"
      role="toolbar"
      aria-label={t("fcboard.document_toolbar")}
    >
      <div className="fc-pdf-toolbar-navigation">
        <button
          type="button"
          aria-label={t("fcboard.document_navigation")}
          title={t("fcboard.document_navigation")}
          aria-expanded={sidebarOpen}
          disabled={!ready}
          onClick={toggleSidebar}
        >
          <OfficeControlIcon name="sidebar" />
        </button>
        <button
          type="button"
          aria-label={t("fcboard.search")}
          title={t("fcboard.search")}
          aria-expanded={findOpen}
          disabled={!ready}
          onClick={toggleFind}
        >
          <OfficeControlIcon name="search" />
        </button>
        <div className="fc-pdf-toolbar-pair">
          <button
            type="button"
            aria-label={t("fcboard.previous_page")}
            title={t("fcboard.previous_page")}
            disabled={navigationBlocked || page === 0}
            onClick={() => go(page - 1)}
          >
            <OfficeControlIcon name="previous" />
          </button>
          <button
            type="button"
            aria-label={t("fcboard.next_page")}
            title={t("fcboard.next_page")}
            disabled={navigationBlocked || page >= pages - 1}
            onClick={() => go(page + 1)}
          >
            <OfficeControlIcon name="next" />
          </button>
        </div>
        <form
          className="fc-document-page-field"
          onSubmit={(event) => {
            event.preventDefault();
            const target = Number(pageInput);
            if (Number.isInteger(target) && target >= 1 && target <= pages) {
              go(target - 1);
            } else {
              setPageInput(String(page + 1));
            }
          }}
        >
          <input
            aria-label={t("fcboard.document_page")}
            inputMode="numeric"
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value)}
            onBlur={() => setPageInput(String(page + 1))}
            disabled={navigationBlocked}
          />
          <span aria-hidden="true">
            {t("fcboard.pdf_page_count", { pages })}
          </span>
        </form>
      </div>
      <div className="fc-pdf-toolbar-scale">
        <div className="fc-pdf-toolbar-pair">
          <button
            type="button"
            aria-label={t("fcboard.zoom_out_document")}
            title={t("fcboard.zoom_out_document")}
            disabled={!ready || zoom <= 0.5}
            onClick={() => changeZoom(zoom - 0.25)}
          >
            <OfficeControlIcon name="zoomOut" />
          </button>
          <button
            type="button"
            aria-label={t("fcboard.zoom_in_document")}
            title={t("fcboard.zoom_in_document")}
            disabled={!ready || zoom >= 4}
            onClick={() => changeZoom(zoom + 0.25)}
          >
            <OfficeControlIcon name="zoomIn" />
          </button>
        </div>
        <PdfZoomMenu
          value={zoomPreset}
          percentage={zoomPercentage}
          select={selectZoom}
        />
      </div>
      <div className="fc-pdf-toolbar-trailing">{readingActions}</div>
    </div>
  );
};
