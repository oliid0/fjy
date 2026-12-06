import { useEffect, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";
import { chevronRight } from "@fcboard/fcboard/components/icons";

import { EpubReadingTools } from "../EpubReadingTools";

import { OfficeControlIcon } from "./OfficeControlIcon";
import { PreviewStrip, usePreviewImage } from "./PreviewStrip";

import type { EpubAppearance } from "../EpubReadingTools";
import type {
  EpubHit,
  EpubLocations,
  DocumentOutline,
  DocumentPage,
  DocumentReader,
} from "../documentReader";

export type DocumentNavigationMode =
  | "pages"
  | "outline"
  | "search"
  | "book"
  | "appearance";

const Thumbnail = ({
  reader,
  page,
  selected,
  displayed,
  onClick,
}: {
  reader: DocumentReader;
  page: DocumentPage;
  selected: boolean;
  displayed?: string;
  onClick: () => void;
}) => {
  const { image, failed } = usePreviewImage(reader, page.index, 160, displayed);
  return (
    <button
      type="button"
      className="fc-document-thumbnail"
      aria-label={page.name}
      aria-current={selected || undefined}
      onClick={onClick}
    >
      {image ? (
        <img src={image} alt="" draggable={false} />
      ) : (
        <div className="fc-document-thumbnail-placeholder" aria-hidden="true">
          {failed ? "–" : ""}
        </div>
      )}
      <span>{page.name}</span>
    </button>
  );
};

const OutlineItems = ({
  entries,
  selected,
  navigate,
}: {
  entries: DocumentOutline[];
  selected: number;
  navigate: (index: number, anchor?: string) => void;
}) => (
  <ul className="fc-document-outline-tree">
    {entries.map(({ title, index, anchor, children }, key) => {
      const destination =
        index === undefined ? (
          <span className="fc-document-outline" title={title}>
            {title}
          </span>
        ) : (
          <button
            type="button"
            title={title}
            className="fc-document-outline"
            aria-current={index === selected ? "location" : undefined}
            onClick={(event) => {
              event.preventDefault();
              navigate(index, anchor);
            }}
          >
            {title}
          </button>
        );
      return (
        <li key={key}>
          {children.length ? (
            <details open>
              <summary>
                <span aria-hidden="true">{chevronRight}</span>
                {destination}
              </summary>
              <OutlineItems
                entries={children}
                selected={selected}
                navigate={navigate}
              />
            </details>
          ) : (
            destination
          )}
        </li>
      );
    })}
  </ul>
);

export const DocumentNavigator = ({
  reader,
  selected,
  mode,
  ratio,
  displayed,
  onMode,
  navigate,
  epub,
}: {
  reader: DocumentReader;
  selected: number;
  mode: DocumentNavigationMode;
  ratio?: number;
  displayed?: string;
  onMode: (mode: DocumentNavigationMode) => void;
  navigate: (index: number) => void;
  epub?: {
    locations?: EpubLocations;
    appearance: EpubAppearance;
    onAppearance: (appearance: EpubAppearance) => void;
    select: (hit: EpubHit) => void;
    anchor: (index: number, anchor: string) => void;
  };
}) => {
  const [outline, setOutline] = useState<DocumentOutline[]>();
  const [failed, setFailed] = useState(false);
  const epubMode =
    reader.epub &&
    (mode === "search" || mode === "book" || mode === "appearance")
      ? mode
      : undefined;
  useEffect(() => {
    if (mode !== "outline" || outline || failed || !reader.outline) {
      return;
    }
    let active = true;
    void reader
      .outline()
      .then((entries) => {
        if (active) {
          setOutline(entries);
        }
      })
      .catch(() => {
        if (active) {
          setFailed(true);
        }
      });
    return () => {
      active = false;
    };
  }, [mode, outline, failed, reader]);

  return (
    <aside
      className="fc-document-navigation"
      aria-label={t("fcboard.document_navigation")}
    >
      {reader.showThumbnails && reader.outline && (
        <div className="fc-pdf-sidebar-toolbar">
          <div
            className="fc-document-navigation-tabs fc-pdf-navigation-tabs"
            role="group"
            aria-label={t("fcboard.document_navigation")}
          >
            <button
              type="button"
              aria-pressed={mode === "pages"}
              aria-label={t("fcboard.document_thumbnails")}
              title={t("fcboard.document_thumbnails")}
              onClick={() => onMode("pages")}
            >
              <OfficeControlIcon name="thumbnails" />
            </button>
            <button
              type="button"
              aria-pressed={mode === "outline"}
              aria-label={t("fcboard.document_outline")}
              title={t("fcboard.document_outline")}
              onClick={() => onMode("outline")}
            >
              <OfficeControlIcon name="outline" />
            </button>
          </div>
        </div>
      )}
      {reader.epub && (
        <div
          className="fc-document-navigation-tabs fc-epub-tabs"
          role="group"
          aria-label={t("fcboard.document_navigation")}
        >
          {(
            [
              ["outline", "outline", "fcboard.document_outline"],
              ["search", "search", "fcboard.search"],
              ["book", "info", "fcboard.document_book_info"],
              ["appearance", "settings", "fcboard.settings"],
            ] as const
          ).map(([tab, icon, key]) => (
            <button
              key={tab}
              type="button"
              title={t(key)}
              aria-label={t(key)}
              aria-pressed={mode === tab}
              onClick={() => onMode(tab)}
            >
              <OfficeControlIcon name={icon} />
            </button>
          ))}
        </div>
      )}
      {mode === "pages" ? (
        <PreviewStrip
          className="fc-document-navigation-scroll fc-pdf-thumbnails"
          pages={reader.pages}
          selected={selected}
          rowHeight={(width) =>
            Math.ceil(Math.min(width * 0.72, 132) / (ratio || 0.75)) + 33
          }
          renderPage={(page, index) => (
            <Thumbnail
              reader={reader}
              page={page}
              selected={index === selected}
              displayed={index === selected ? displayed : undefined}
              onClick={() => navigate(index)}
            />
          )}
        />
      ) : (
        <div className="fc-document-navigation-scroll">
          {reader.epub && epub && (
            <EpubReadingTools book={reader.epub} mode={epubMode} {...epub} />
          )}
          {!epubMode &&
            mode === "outline" &&
            (outline?.length ? (
              <OutlineItems
                entries={outline}
                selected={reader.pages[selected]?.index}
                navigate={(index, anchor) => {
                  const target = reader.pages.findIndex(
                    (page) => page.index === index,
                  );
                  if (target >= 0) {
                    if (epub && anchor !== undefined) {
                      epub.anchor(target, anchor);
                    } else {
                      navigate(target);
                    }
                  }
                }}
              />
            ) : (
              <p role={failed ? "alert" : "status"}>
                {t(
                  failed
                    ? "alerts.couldNotLoadInvalidFile"
                    : outline
                    ? "fcboard.document_no_outline"
                    : "fcboard.processing",
                )}
              </p>
            ))}
        </div>
      )}
    </aside>
  );
};
