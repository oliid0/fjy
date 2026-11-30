import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";
import { chevronRight } from "@fcboard/fcboard/components/icons";

import { EpubReadingTools } from "./EpubReadingTools";
import { boardFileKind } from "./fileTypes";
import { OfficeControlIcon } from "./OfficeControlIcon";

import type { EpubAppearance } from "./EpubReadingTools";
import type {
  EpubHit,
  EpubLocations,
  DocumentAttachment,
  DocumentLayer,
  DocumentOutline,
  DocumentPage,
  DocumentReader,
} from "./documentReader";

export type DocumentNavigationMode =
  | "pages"
  | "outline"
  | "layers"
  | "attachments"
  | "search"
  | "book"
  | "appearance";

const Thumbnail = ({
  reader,
  page,
  selected,
  onClick,
}: {
  reader: DocumentReader;
  page: DocumentPage;
  selected: boolean;
  onClick: () => void;
}) => {
  const [image, setImage] = useState("");
  useEffect(() => {
    if (!reader.showThumbnails) {
      return;
    }
    const request = new AbortController();
    let url: string | undefined;
    const scheduled = setTimeout(() => {
      void reader
        .render(page.index, 160, request.signal)
        .then((frame) => {
          if (!request.signal.aborted && frame.image) {
            url = URL.createObjectURL(frame.image);
            setImage(url);
          }
        })
        .catch(() => {});
    }, 120);
    return () => {
      request.abort();
      clearTimeout(scheduled);
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [reader, page.index]);
  return (
    <button
      type="button"
      className="fc-document-thumbnail"
      aria-label={page.name}
      aria-current={selected || undefined}
      onClick={onClick}
    >
      {image && <img src={image} alt="" />}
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
            <details>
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
  visualVersion,
  selected,
  mode,
  onMode,
  slideDeck,
  slideRatio,
  changeLayer,
  openAttachment,
  navigate,
  epub,
}: {
  reader: DocumentReader;
  visualVersion: number;
  selected: number;
  mode: DocumentNavigationMode;
  onMode: (mode: DocumentNavigationMode) => void;
  slideDeck: boolean;
  slideRatio: number;
  changeLayer: (id: string, visible: boolean) => Promise<void>;
  openAttachment?: (file: File) => Promise<void>;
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
  const [attachments, setAttachments] = useState<DocumentAttachment[]>();
  const [attachmentError, setAttachmentError] = useState(false);
  const [openingAttachment, setOpeningAttachment] = useState(false);
  const [layers, setLayers] = useState<DocumentLayer[]>();
  const [layerPending, setLayerPending] = useState(false);
  const [layerError, setLayerError] = useState(false);
  const epubMode =
    reader.epub &&
    (mode === "search" || mode === "book" || mode === "appearance")
      ? mode
      : undefined;
  const rowHeight = slideDeck
    ? Math.max(64, Math.ceil((width - 12) / (slideRatio || 16 / 9)) + 12)
    : Math.max(78, Math.ceil(height / 3));
  const visible = slideDeck ? Math.ceil(height / rowHeight) + 1 : 3;
  const start = Math.min(
    Math.max(0, reader.pages.length - visible),
    Math.floor(top / rowHeight),
  );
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
    if (content.current) {
      content.current.scrollTop = 0;
    }
  }, [mode]);
  useEffect(() => {
    const scroll = content.current;
    if (!scroll || mode !== "pages") {
      return;
    }
    const position = selected * rowHeight;
    if (
      position < scroll.scrollTop ||
      position + rowHeight > scroll.scrollTop + scroll.clientHeight
    ) {
      scroll.scrollTop = Math.max(0, position - rowHeight);
    }
  }, [mode, selected, rowHeight]);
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

  useEffect(() => {
    if (mode !== "layers" || !reader.layers) {
      return;
    }
    let active = true;
    void reader.layers().then(
      (items) => {
        if (active) {
          setLayers(items);
        }
      },
      () => {
        if (active) {
          setLayerError(true);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [mode, reader]);
  useEffect(() => {
    if (mode !== "attachments" || !reader.attachments || attachments) {
      return;
    }
    let active = true;
    setAttachmentError(false);
    void reader.attachments().then(
      (files) => {
        if (active) {
          setAttachments(files);
        }
      },
      () => {
        if (active) {
          setAttachmentError(true);
        }
      },
    );
    return () => {
      active = false;
    };
  }, [mode, reader, attachments]);

  const toggleLayer = async (id: string, visible: boolean) => {
    if (!reader.layers) {
      return;
    }
    setLayerPending(true);
    setLayerError(false);
    try {
      await changeLayer(id, visible);
      setLayers(await reader.layers());
    } catch {
      setLayerError(true);
    } finally {
      setLayerPending(false);
    }
  };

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
          {reader.attachments && (
            <button
              type="button"
              aria-pressed={mode === "attachments"}
              aria-label={t("fcboard.document_attachments")}
              title={t("fcboard.document_attachments")}
              onClick={() => onMode("attachments")}
            >
              <OfficeControlIcon name="attachments" />
            </button>
          )}
          {reader.layers && (
            <button
              type="button"
              aria-pressed={mode === "layers"}
              aria-label={t("labels.layers")}
              title={t("labels.layers")}
              onClick={() => onMode("layers")}
            >
              <OfficeControlIcon name="layers" />
            </button>
          )}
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
      {slideDeck && (
        <div className="fc-document-slide-count">
          {t("fcboard.office_slide_count", { count: reader.pages.length })}
        </div>
      )}
      <div
        key={reader.epub ? "epub" : mode}
        ref={content}
        className="fc-document-navigation-scroll"
        onScroll={(event) => setTop(event.currentTarget.scrollTop)}
      >
        {reader.epub && epub && (
          <EpubReadingTools book={reader.epub} mode={epubMode} {...epub} />
        )}
        {epubMode ? null : mode === "attachments" ? (
          <>
            {attachments?.map(({ id, file }) =>
              openAttachment && boardFileKind(file) === "document" ? (
                <button
                  key={id}
                  type="button"
                  className="fc-document-outline"
                  title={file.name}
                  disabled={openingAttachment}
                  onClick={() => {
                    setOpeningAttachment(true);
                    setAttachmentError(false);
                    void openAttachment(file)
                      .catch(() => setAttachmentError(true))
                      .finally(() => setOpeningAttachment(false));
                  }}
                >
                  {file.name}
                </button>
              ) : (
                <p key={id}>{file.name}</p>
              ),
            )}
            {attachmentError ? (
              <p role="alert">{t("alerts.couldNotLoadInvalidFile")}</p>
            ) : (
              !attachments?.length && (
                <p role="status">
                  {t(
                    attachments
                      ? "fcboard.document_no_attachments"
                      : "fcboard.processing",
                  )}
                </p>
              )
            )}
          </>
        ) : mode === "layers" ? (
          <>
            {layers?.length ? (
              <div className="fc-document-layers">
                {layers.map(({ id, title, visible }) => (
                  <label key={id}>
                    <input
                      type="checkbox"
                      checked={visible}
                      disabled={layerPending}
                      onChange={(event) =>
                        void toggleLayer(id, event.target.checked)
                      }
                    />
                    {title}
                  </label>
                ))}
              </div>
            ) : (
              !layerError && (
                <p role="status">
                  {t(
                    layers
                      ? "fcboard.document_no_layers"
                      : "fcboard.processing",
                  )}
                </p>
              )
            )}
            {layerError && (
              <p role="alert">{t("alerts.couldNotLoadInvalidFile")}</p>
            )}
          </>
        ) : mode === "outline" ? (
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
            {reader.pages.slice(start, start + visible).map((page, slot) => {
              const index = start + slot;
              return (
                <div
                  key={page.index}
                  className="fc-document-navigation-item"
                  style={{ top: index * rowHeight, height: rowHeight }}
                >
                  <Thumbnail
                    key={visualVersion}
                    reader={reader}
                    page={page}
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
