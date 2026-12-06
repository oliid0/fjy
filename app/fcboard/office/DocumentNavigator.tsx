import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";
import { chevronRight } from "@fcboard/fcboard/components/icons";

import { EpubReadingTools } from "../EpubReadingTools";

import { OfficeControlIcon } from "./OfficeControlIcon";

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
  width,
  selected,
  onClick,
}: {
  reader: DocumentReader;
  page: DocumentPage;
  width: number;
  selected: boolean;
  onClick: () => void;
}) => {
  const [image, setImage] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!reader.showThumbnails) {
      return;
    }
    const request = new AbortController();
    let url: string | undefined;
    const scheduled = setTimeout(() => {
      void reader
        .render(page.index, width, request.signal)
        .then((frame) => {
          if (request.signal.aborted) {
            return;
          }
          if (frame.image) {
            url = URL.createObjectURL(frame.image);
            setImage(url);
          } else {
            setFailed(true);
          }
        })
        .catch(() => {
          if (!request.signal.aborted) {
            setFailed(true);
          }
        });
    }, 120);
    return () => {
      request.abort();
      clearTimeout(scheduled);
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [reader, page.index, width]);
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
  onMode,
  slideDeck,
  slideRatio,
  navigate,
  epub,
}: {
  reader: DocumentReader;
  selected: number;
  mode: DocumentNavigationMode;
  onMode: (mode: DocumentNavigationMode) => void;
  slideDeck: boolean;
  slideRatio: number;
  navigate: (index: number) => void;
  epub?: {
    locations?: EpubLocations;
    appearance: EpubAppearance;
    onAppearance: (appearance: EpubAppearance) => void;
    select: (hit: EpubHit) => void;
    anchor: (index: number, anchor: string) => void;
  };
}) => {
  const content = useRef<HTMLDivElement>(null);
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(300);
  const [width, setWidth] = useState(160);
  const [outline, setOutline] = useState<DocumentOutline[]>();
  const [failed, setFailed] = useState(false);
  const epubMode =
    reader.epub &&
    (mode === "search" || mode === "book" || mode === "appearance")
      ? mode
      : undefined;
  const rowHeight = slideDeck
    ? Math.ceil(Math.max(1, width - 28) / (slideRatio || 16 / 9)) + 22
    : Math.ceil(Math.min(width * 0.72, 132) / 0.75) + 33;
  const start = Math.floor(top / rowHeight);
  const end = Math.ceil((top + height) / rowHeight);
  useEffect(() => {
    if (!content.current) {
      return;
    }
    const resize = new ResizeObserver(([entry]) => {
      setHeight(entry.contentRect.height);
      setWidth(entry.contentRect.width);
    });
    resize.observe(content.current);
    return () => resize.disconnect();
  }, [mode]);
  useEffect(() => {
    setTop(0);
  }, [mode]);
  useEffect(() => {
    const scroll = content.current;
    if (!scroll || mode !== "pages") {
      return;
    }
    const position = selected * rowHeight;
    const viewportHeight = scroll.clientHeight || height;
    if (position < scroll.scrollTop) {
      scroll.scrollTop = position;
    } else if (position + rowHeight > scroll.scrollTop + viewportHeight) {
      scroll.scrollTop = position + Math.min(0, rowHeight - viewportHeight);
    }
    setTop(scroll.scrollTop);
  }, [height, mode, selected, rowHeight]);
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
      data-slide-deck={slideDeck || undefined}
      aria-label={t("fcboard.document_navigation")}
    >
      {reader.showThumbnails && reader.outline && (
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
      <div
        key={reader.epub ? "epub" : mode}
        ref={content}
        className="fc-document-navigation-scroll"
        data-thumbnails={mode === "pages" || undefined}
        onScroll={(event) => setTop(event.currentTarget.scrollTop)}
      >
        {reader.epub && epub && (
          <EpubReadingTools book={reader.epub} mode={epubMode} {...epub} />
        )}
        {epubMode ? null : mode === "outline" ? (
          outline?.length ? (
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
          )
        ) : (
          <div
            style={{
              height: reader.pages.length * rowHeight,
              position: "relative",
            }}
          >
            {reader.pages.slice(start, end).map((page, slot) => {
              const index = start + slot;
              return (
                <div
                  key={page.index}
                  className="fc-document-navigation-item"
                  style={{ top: index * rowHeight, height: rowHeight }}
                >
                  <Thumbnail
                    reader={reader}
                    page={page}
                    width={slideDeck ? 192 : 160}
                    selected={index === selected}
                    onClick={() => navigate(index)}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
