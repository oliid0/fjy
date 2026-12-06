import { t } from "@fcboard/fcboard/i18n";

import { PreviewStrip, usePreviewImage } from "./PreviewStrip";

import type { DocumentPage, DocumentReader } from "../documentReader";

const THUMB_WIDTH = 192;

const SlideThumbnail = ({
  reader,
  slide,
  active,
  displayed,
  select,
}: {
  reader: DocumentReader;
  slide: DocumentPage;
  active: boolean;
  displayed?: string;
  select: () => void;
}) => {
  const { image, failed } = usePreviewImage(
    reader,
    slide.index,
    THUMB_WIDTH,
    displayed,
  );
  return (
    <button
      type="button"
      className="fc-ppt-thumb"
      aria-label={slide.name}
      aria-current={active || undefined}
      onClick={select}
    >
      {image ? (
        <img src={image} alt="" draggable={false} />
      ) : (
        <span className="fc-ppt-thumb-placeholder" aria-hidden="true">
          {failed ? "–" : ""}
        </span>
      )}
      <span className="fc-ppt-thumb-num">{slide.name}</span>
    </button>
  );
};

/** Slide list from the Office Viewer presentation layout, driven by the current reader. */
export const PowerPointThumbnails = ({
  reader,
  selected,
  ratio,
  displayed,
  select,
}: {
  reader: DocumentReader;
  selected: number;
  ratio: number;
  displayed?: string;
  select: (index: number) => void;
}) => (
  <aside
    className="fc-ppt-thumbnails"
    aria-label={t("fcboard.document_navigation")}
  >
    <PreviewStrip
      className="fc-ppt-thumbnails-list"
      pages={reader.pages}
      selected={selected}
      rowHeight={(width) =>
        Math.ceil(Math.max(1, width - 28) / (ratio || 16 / 9)) + 22
      }
      renderPage={(slide, index) => (
        <SlideThumbnail
          reader={reader}
          slide={slide}
          active={index === selected}
          displayed={index === selected ? displayed : undefined}
          select={() => select(index)}
        />
      )}
    />
  </aside>
);
