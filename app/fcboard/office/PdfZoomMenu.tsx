import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "@fcboard/fcboard/i18n";

const values = [
  "auto",
  "actual",
  "fit",
  "width",
  "0.5",
  "0.75",
  "1",
  "1.25",
  "1.5",
  "2",
  "3",
  "4",
];
const label = (value: string, percentage: number) => {
  switch (value) {
    case "auto":
      return t("fcboard.document_zoom_auto");
    case "actual":
      return t("fcboard.document_zoom_actual");
    case "fit":
      return t("fcboard.document_zoom_fit");
    case "width":
      return t("fcboard.document_zoom_width");
    case "custom":
      return `${percentage}%`;
    default:
      return `${Number(value) * 100}%`;
  }
};

export const PdfZoomMenu = ({
  value,
  percentage,
  select,
}: {
  value: string;
  percentage: number;
  select: (preset: string) => void;
}) => {
  const [visible, setVisible] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  const id = useId();
  const host = opener.current?.closest<HTMLElement>(".fc-document-window-view");
  const close = (refocus: boolean) => {
    setVisible(false);
    if (refocus) {
      opener.current?.focus();
    }
  };
  useLayoutEffect(() => {
    const button = opener.current;
    if (!visible || !host || !button || !menu.current) {
      return;
    }
    const popup = menu.current;
    const update = () => {
      const outer = host.getBoundingClientRect();
      const trigger = button.getBoundingClientRect();
      const sx = outer.width / host.offsetWidth || 1;
      const sy = outer.height / host.offsetHeight || 1;
      const width = Math.min(
        host.clientWidth - 8,
        Math.max(140, button.offsetWidth),
      );
      popup.style.width = `${width}px`;
      popup.style.left = `${Math.max(
        4,
        Math.min(
          (trigger.left - outer.left) / sx,
          host.clientWidth - width - 4,
        ),
      )}px`;
      const top = (trigger.bottom - outer.top) / sy + 4;
      popup.style.top = `${top}px`;
      popup.style.maxHeight = `${Math.max(
        38,
        Math.min(300, host.clientHeight - top - 4),
      )}px`;
    };
    update();
    (
      popup.querySelector<HTMLElement>('[aria-selected="true"]') ||
      popup.querySelector<HTMLElement>("button")
    )?.focus({ preventScroll: true });
    const observer = new ResizeObserver(update);
    observer.observe(host);
    host.addEventListener("scroll", update, true);
    return () => {
      observer.disconnect();
      host.removeEventListener("scroll", update, true);
    };
  }, [host, visible]);
  useEffect(() => {
    if (!visible) {
      return;
    }
    const dismiss = (event: PointerEvent) => {
      const target = event.target as Node;
      if (
        !opener.current?.contains(target) &&
        !menu.current?.contains(target)
      ) {
        setVisible(false);
      }
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [visible]);
  return (
    <>
      <button
        className="fc-pdf-zoom-trigger"
        ref={opener}
        type="button"
        aria-label={t("buttons.zoomIn")}
        aria-haspopup="listbox"
        aria-expanded={visible}
        aria-controls={visible ? id : undefined}
        onClick={() => setVisible(!visible)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.stopPropagation();
            event.preventDefault();
            setVisible(true);
          }
        }}
      >
        <span>{label(value, percentage)}</span>
        <span aria-hidden="true" className="fc-pdf-zoom-arrow" />
      </button>
      {visible &&
        host &&
        createPortal(
          <ul
            ref={menu}
            id={id}
            className="fc-pdf-zoom-menu"
            role="listbox"
            aria-label={t("buttons.zoomIn")}
            onBlur={(event) => {
              if (
                event.relatedTarget !== opener.current &&
                !event.currentTarget.contains(event.relatedTarget)
              ) {
                close(false);
              }
            }}
            onKeyDown={(event) => {
              const buttons = Array.from(
                event.currentTarget.querySelectorAll("button"),
              );
              const index = buttons.indexOf(event.target as HTMLButtonElement);
              const key = event.key;
              if (key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                close(true);
              } else if (
                ["ArrowUp", "ArrowDown", "Home", "End"].includes(key)
              ) {
                event.preventDefault();
                event.stopPropagation();
                const next =
                  key === "Home"
                    ? 0
                    : key === "End"
                    ? buttons.length - 1
                    : (index +
                        (key === "ArrowDown" ? 1 : -1) +
                        buttons.length) %
                      buttons.length;
                buttons[next]?.focus();
              }
            }}
          >
            {values.map((preset) => (
              <li role="presentation" key={preset}>
                <button
                  type="button"
                  role="option"
                  aria-selected={preset === value}
                  onClick={() => {
                    select(preset);
                    close(true);
                  }}
                >
                  {label(preset, percentage)}
                </button>
              </li>
            ))}
          </ul>,
          host,
        )}
    </>
  );
};
