import { useEffect, useState } from "react";

import type { CSSProperties } from "react";
import type { DocumentReader } from "../documentReader";

export const DocumentPageImage = ({
  reader,
  index,
  style,
  onSelect,
}: {
  reader: DocumentReader;
  index: number;
  style: CSSProperties;
  onSelect: () => void;
}) => {
  const [image, setImage] = useState("");
  useEffect(() => {
    const request = new AbortController();
    let url: string | undefined;
    const timer = setTimeout(() => {
      void reader
        .render(index, 320, request.signal)
        .then((frame) => {
          if (frame.image && !request.signal.aborted) {
            url = URL.createObjectURL(frame.image);
            setImage(url);
          }
        })
        .catch(() => {});
    }, 80);
    return () => {
      request.abort();
      clearTimeout(timer);
      if (url) {
        URL.revokeObjectURL(url);
      }
    };
  }, [reader, index]);
  return (
    <button
      type="button"
      aria-label={reader.pages[index]?.name}
      className="fc-document-page-neighbor"
      style={style}
      onClick={onSelect}
    >
      {image && <img src={image} alt="" draggable={false} />}
    </button>
  );
};
