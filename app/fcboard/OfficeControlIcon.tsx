import sidebar from "./office-icons/pdf/sidebarToggle.svg?url";
import search from "./office-icons/pdf/search.svg?url";
import previous from "./office-icons/pdf/pageUp.svg?url";
import next from "./office-icons/pdf/pageDown.svg?url";
import zoomIn from "./office-icons/pdf/zoomIn.svg?url";
import zoomOut from "./office-icons/pdf/zoomOut.svg?url";
import annotate from "./office-icons/pdf/editorInk.svg?url";
import save from "./office-icons/pdf/download.svg?url";
import fullscreen from "./office-icons/pdf/presentationMode.svg?url";
import moon from "./office-icons/pdf/moon.svg?url";
import bulb from "./office-icons/pdf/bulb.svg?url";
import close from "./office-icons/spreadsheet/close.svg?url";
import left from "./office-icons/spreadsheet/chevron-left.svg?url";
import right from "./office-icons/spreadsheet/chevron-right.svg?url";

import thumbnails from "./office-icons/pdf/thumbnails.svg?url";
import outline from "./office-icons/pdf/outline.svg?url";
import attachments from "./office-icons/pdf/attachments.svg?url";
import layers from "./office-icons/pdf/layers.svg?url";
import findPrevious from "./office-icons/pdf/findPrevious.svg?url";
import findNext from "./office-icons/pdf/findNext.svg?url";

import add from "./office-icons/spreadsheet/add.svg?url";
import more from "./office-icons/spreadsheet/ellipsis.svg?url";
import info from "./office-icons/editor/info.svg?url";
import settings from "./office-icons/editor/editor-panel.svg?url";

const icons = {
  add,
  more,
  info,
  settings,
  sidebar,
  search,
  previous,
  next,
  zoomIn,
  zoomOut,
  annotate,
  save,
  fullscreen,
  moon,
  bulb,
  close,
  left,
  right,
  thumbnails,
  outline,
  attachments,
  layers,
  findPrevious,
  findNext,
};

export const OfficeControlIcon = ({ name }: { name: keyof typeof icons }) => (
  <span
    className="fc-office-control-icon"
    aria-hidden="true"
    style={{
      WebkitMaskImage: `url("${icons[name]}")`,
      maskImage: `url("${icons[name]}")`,
    }}
  />
);
