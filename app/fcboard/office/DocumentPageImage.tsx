import { usePreviewImage } from "./PreviewStrip";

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
  const { image } = usePreviewImage(reader, index, 320);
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
