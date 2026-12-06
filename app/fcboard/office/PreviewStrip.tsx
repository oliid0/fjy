import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { ReactNode } from "react";
import type { DocumentPage, DocumentReader } from "../documentReader";

/** Mount only the preview cards in the scrollport, keeping their full scroll range. */
export const PreviewStrip = ({
  pages,
  selected,
  className,
  rowHeight,
  renderPage,
}: {
  pages: DocumentPage[];
  selected: number;
  className: string;
  rowHeight: (width: number) => number;
  renderPage: (page: DocumentPage, index: number) => ReactNode;
}) => {
  const list = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ width: 160, height: 300 });
  const [scrollTop, setScrollTop] = useState(0);
  const height = rowHeight(bounds.width);
  useLayoutEffect(() => {
    const node = list.current!;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        setBounds({ width, height });
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const node = list.current!;
    const top = selected * height;
    const visibleHeight = node.clientHeight || bounds.height;
    if (top < node.scrollTop) {
      node.scrollTop = top;
    } else if (top + height > node.scrollTop + visibleHeight) {
      node.scrollTop = top + Math.min(0, height - visibleHeight);
    }
    setScrollTop(node.scrollTop);
  }, [bounds.height, height, selected]);
  const first = Math.max(0, Math.floor(scrollTop / height));
  const end = Math.ceil((scrollTop + bounds.height) / height);
  return (
    <div
      ref={list}
      className={className}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
    >
      <div
        className="fc-office-preview-strip"
        style={{ height: pages.length * height }}
      >
        {pages.slice(first, end).map((page, slot) => {
          const index = first + slot;
          return (
            <div key={page.index} style={{ top: index * height, height }}>
              {renderPage(page, index)}
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const usePreviewImage = (
  reader: DocumentReader,
  index: number,
  width: number,
  displayed?: string,
) => {
  const [result, setResult] = useState<{
    reader: DocumentReader;
    index: number;
    width: number;
    image?: string;
    failed?: boolean;
  }>();
  useEffect(() => {
    if (displayed) {
      return;
    }
    const request = new AbortController();
    let url: string | undefined;
    const timer = setTimeout(() => {
      void reader
        .render(index, width, request.signal)
        .then(({ image }) => {
          if (request.signal.aborted) {
            return;
          }
          if (image) {
            url = URL.createObjectURL(image);
            setResult({ reader, index, width, image: url });
          } else {
            setResult({ reader, index, width, failed: true });
          }
        })
        .catch(() => {
          if (!request.signal.aborted) {
            setResult({ reader, index, width, failed: true });
          }
        });
    }, 120);
    return () => {
      request.abort();
      clearTimeout(timer);
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [displayed, index, reader, width]);
  if (displayed) {
    return { image: displayed, failed: false };
  }
  return result?.reader === reader &&
    result.index === index &&
    result.width === width
    ? result
    : { image: undefined, failed: false };
};
