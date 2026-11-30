import { useEffect, useRef, useState } from "react";
import { t } from "@fcboard/fcboard/i18n";

import { OfficeControlIcon } from "./OfficeControlIcon";

export type WorksheetAction =
  | "add"
  | "duplicate"
  | "delete"
  | "rename"
  | "protection";

const TAB_SCROLL_STEP = 180;

export const WorksheetTabs = ({
  sheets,
  active,
  disabled,
  open,
  reorder,
  manage,
  protectedSheet,
  protectedByPassword,
}: {
  sheets: ReadonlyMap<string, number>;
  active: string;
  disabled: boolean;
  open: (index: number) => void;
  reorder: (source: string, target: string) => void;
  manage?: (
    action: WorksheetAction,
    name: string,
    value?: string,
  ) => Promise<boolean>;
  protectedSheet?: boolean;
  protectedByPassword?: boolean;
}) => {
  const [menu, setMenu] = useState<string>();
  const [allOpen, setAllOpen] = useState(false);
  const [rename, setRename] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const close = () => {
    setRename(undefined);
    setDeleting(false);
    setMenu(undefined);
    setAllOpen(false);
  };
  useEffect(() => {
    if (!menu && !allOpen) {
      return;
    }
    const dismiss = (event: PointerEvent) => {
      if (!anchor.current?.contains(event.target as Node)) {
        setMenu(undefined);
        setRename(undefined);
        setDeleting(false);
        setAllOpen(false);
      }
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [menu, allOpen]);
  const run = async (action: WorksheetAction, name: string, value?: string) => {
    setBusy(true);
    try {
      if (await manage?.(action, name, value)) {
        close();
      }
    } finally {
      setBusy(false);
    }
  };
  const strip = useRef<HTMLDivElement>(null);
  const dragged = useRef<string | undefined>(undefined);
  const names = [...sheets.keys()];
  const selected = names.indexOf(active);
  const [overflow, setOverflow] = useState({ start: false, end: false });
  const update = () => {
    const tabs = strip.current;
    if (tabs) {
      const range = tabs.scrollWidth - tabs.clientWidth;
      const offset = Math.abs(tabs.scrollLeft);
      setOverflow({ start: offset > 1, end: offset < range - 1 });
    }
  };
  useEffect(() => {
    const tabs = strip.current;
    if (!tabs) {
      return;
    }
    const resize = new ResizeObserver(update);
    resize.observe(tabs);
    for (const tab of tabs.children) {
      resize.observe(tab);
    }
    update();
    return () => resize.disconnect();
  }, [sheets]);
  useEffect(() => {
    strip.current
      ?.querySelector("[aria-selected='true']")
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [active]);
  const scroll = (step: number) => {
    const tabs = strip.current;
    if (!tabs) {
      return;
    }
    const direction = getComputedStyle(tabs).direction === "rtl" ? -1 : 1;
    const range = (tabs.scrollWidth - tabs.clientWidth) * direction;
    tabs.scrollLeft =
      step === -2
        ? 0
        : step === 2
        ? range
        : tabs.scrollLeft + step * TAB_SCROLL_STEP * direction;
    update();
  };
  return (
    <>
      <div
        className="fc-office-sheet-scroll"
        role="group"
        aria-label={t("fcboard.document_worksheets")}
      >
        <button
          type="button"
          data-edge="start"
          aria-label={t("fcboard.office_first_worksheet")}
          disabled={!overflow.start}
          onClick={() => scroll(-2)}
        >
          <OfficeControlIcon name="left" />
        </button>
        <button
          type="button"
          aria-label={t("fcboard.office_scroll_worksheets_back")}
          disabled={!overflow.start}
          onClick={() => scroll(-1)}
        >
          <OfficeControlIcon name="left" />
        </button>
        <button
          type="button"
          aria-label={t("fcboard.office_scroll_worksheets_forward")}
          disabled={!overflow.end}
          onClick={() => scroll(1)}
        >
          <OfficeControlIcon name="right" />
        </button>
        <button
          type="button"
          data-edge="end"
          aria-label={t("fcboard.office_last_worksheet")}
          disabled={!overflow.end}
          onClick={() => scroll(2)}
        >
          <OfficeControlIcon name="right" />
        </button>
      </div>
      <div
        ref={strip}
        role="tablist"
        aria-label={t("fcboard.document_worksheets")}
        onScroll={update}
      >
        {[...sheets].map(([name, index]) => (
          <button
            type="button"
            role="tab"
            key={name}
            disabled={disabled}
            aria-selected={active === name}
            draggable={!disabled && sheets.size > 1}
            onDragStart={(event) => {
              dragged.current = name;
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", name);
            }}
            onDragEnd={() => {
              dragged.current = undefined;
            }}
            onDragOver={(event) => {
              if (dragged.current && dragged.current !== name) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (dragged.current) {
                reorder(dragged.current, name);
                dragged.current = undefined;
              }
            }}
            onDoubleClick={() => {
              if (manage) {
                setMenu(name);
                setRename(name);
              }
            }}
            onContextMenu={(event) => {
              if (manage) {
                event.preventDefault();
                setRename(undefined);
                setDeleting(false);
                setMenu(name);
              }
            }}
            onClick={() => open(index)}
          >
            {name}
          </button>
        ))}
      </div>
      {(manage || (sheets.size > 1 && (overflow.start || overflow.end))) && (
        <div
          ref={anchor}
          className="fc-office-sheet-tools"
          onKeyDown={(event) => {
            if (event.key === "Escape" && (menu || allOpen)) {
              event.stopPropagation();
              close();
            }
          }}
        >
          {manage && (
            <button
              type="button"
              title={t("fcboard.office_add_worksheet")}
              aria-label={t("fcboard.office_add_worksheet")}
              disabled={disabled || busy}
              onClick={() => void run("add", active)}
            >
              <OfficeControlIcon name="add" />
            </button>
          )}
          <button
            type="button"
            title={t(
              manage
                ? "fcboard.office_worksheet_menu"
                : "fcboard.office_all_worksheets",
            )}
            aria-label={t(
              manage
                ? "fcboard.office_worksheet_menu"
                : "fcboard.office_all_worksheets",
            )}
            aria-expanded={!!menu || allOpen}
            disabled={disabled || busy}
            onClick={() => {
              if (menu || allOpen) {
                close();
              } else if (manage) {
                setMenu(active);
              } else {
                setAllOpen(true);
              }
            }}
          >
            <OfficeControlIcon name="more" />
          </button>
          {allOpen && (
            <div
              className="fc-office-sheet-menu"
              aria-label={t("fcboard.office_all_worksheets")}
            >
              {[...sheets].map(([name, position]) => (
                <button
                  key={name}
                  type="button"
                  aria-current={name === active ? "page" : undefined}
                  onClick={() => {
                    close();
                    open(position);
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          {menu && (
            <div
              className="fc-office-sheet-menu"
              aria-label={t("fcboard.office_worksheet_menu")}
            >
              {rename !== undefined ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run("rename", menu, rename);
                  }}
                >
                  <input
                    aria-label={t("fcboard.office_rename_worksheet")}
                    value={rename}
                    maxLength={31}
                    ref={(field) => {
                      field?.focus();
                    }}
                    onChange={(event) => setRename(event.target.value)}
                  />
                  <button type="submit" disabled={busy || !rename.trim()}>
                    {t("buttons.confirm")}
                  </button>
                  <button type="button" onClick={close}>
                    {t("buttons.cancel")}
                  </button>
                </form>
              ) : deleting ? (
                <>
                  <p>
                    {t("fcboard.office_confirm_delete_worksheet", {
                      name: menu,
                    })}
                  </p>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run("delete", menu)}
                  >
                    {t("fcboard.office_delete_worksheet")}
                  </button>
                  <button type="button" onClick={close}>
                    {t("buttons.cancel")}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setRename(menu)}
                  >
                    {t("fcboard.office_rename_worksheet")}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run("duplicate", menu)}
                  >
                    {t("fcboard.office_duplicate_worksheet")}
                  </button>
                  <button
                    type="button"
                    disabled={busy || sheets.size <= 1}
                    onClick={() => setDeleting(true)}
                  >
                    {t("fcboard.office_delete_worksheet")}
                  </button>
                  {sheets.size > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setMenu(undefined);
                          setAllOpen(true);
                        }}
                      >
                        {t("fcboard.office_all_worksheets")}
                      </button>
                      <button
                        type="button"
                        disabled={busy || menu !== active || selected <= 0}
                        onClick={() => {
                          reorder(active, names[selected - 1]);
                          close();
                        }}
                      >
                        {t("fcboard.office_move_worksheet_before")}
                      </button>
                      <button
                        type="button"
                        disabled={
                          busy ||
                          menu !== active ||
                          selected >= names.length - 1
                        }
                        onClick={() => {
                          reorder(active, names[selected + 1]);
                          close();
                        }}
                      >
                        {t("fcboard.office_move_worksheet_after")}
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    disabled={busy || menu !== active || protectedByPassword}
                    onClick={() => void run("protection", menu)}
                  >
                    {t(
                      protectedSheet
                        ? "fcboard.office_unprotect_worksheet"
                        : "fcboard.office_protect_worksheet",
                    )}
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
};
