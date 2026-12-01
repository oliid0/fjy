import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Capacitor } from "@capacitor/core";
import { t, useI18n } from "@fcboard/fcboard/i18n";

import { classroomCommands } from "./commands";
import { Classroom } from "./native";
import { searchAddress } from "./searchService";
import type { SearchKind } from "./searchService";
import switchIcon from "./factory-search-icons/switch.svg";
import hideIcon from "./factory-search-icons/hide.svg";
import closeIcon from "./factory-search-icons/close.svg";
import clearIcon from "./factory-search-icons/clear.svg";
import searchIcon from "./factory-search-icons/search.svg";
import wordIcon from "./factory-search-icons/word.svg";
import photoIcon from "./factory-search-icons/photo.svg";
import videoIcon from "./factory-search-icons/video.svg";
import "./IntegratedSearch.scss";

const native = () => Capacitor.getPlatform() === "android";
const kinds = {
  web: ["fcboard.search_web", wordIcon],
  photo: ["fcboard.search_images", photoIcon],
  video: ["fcboard.search_videos", videoIcon],
} as const;
const SearchWindow = ({
  keyword,
  hidden,
  onShow,
  onClose,
  onHide,
}: {
  keyword: string;
  hidden: boolean;
  onShow: () => void;
  onClose: () => void;
  onHide: () => void;
}) => {
  useI18n();
  const [id] = useState(() => crypto.randomUUID());
  const [query, setQuery] = useState(keyword);
  const [submitted, setSubmitted] = useState(keyword.trim());
  const [kind, setKind] = useState<SearchKind>("web");
  const [address, setAddress] = useState(
    keyword.trim() ? searchAddress("web", keyword) : "",
  );
  const [side, setSide] = useState(() => {
    try {
      return localStorage.getItem("fcboard.search.side") === "left"
        ? "left"
        : "right";
    } catch {
      return "right";
    }
  });
  const [state, setState] = useState({
    back: false,
    forward: false,
    loading: false,
    error: "",
  });
  const slot = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const report = useCallback((error: unknown) => {
    setState((previous) => ({
      ...previous,
      loading: false,
      error: String(error),
    }));
  }, []);
  useEffect(() => {
    if (!native()) return;
    let active = true;
    const listener = Classroom.addListener("searchBrowserState", (event) => {
      if (!active || event.id !== id) return;
      setState(event);
      if (event.url) {
        const url = new URL(event.url);
        const category =
          url.hostname === "image.baidu.com"
            ? "photo"
            : url.pathname === "/sf/vsearch" &&
              url.searchParams.get("pd") === "video"
            ? "video"
            : "web";
        setKind(category);
        const term =
          url.hostname.endsWith(".baidu.com") &&
          (url.searchParams.get("wd") || url.searchParams.get("word"));
        if (term) setSubmitted(term);
      }
    });
    void listener
      .then(async () => {
        if (!active) return;
        await Classroom.searchBrowser({ id, action: "open" });
        if (active) setReady(true);
      })
      .catch((error) => {
        if (active) report(error);
      });
    return () => {
      active = false;
      void listener.then((handle) => handle.remove()).catch(() => {});
      void Classroom.searchBrowser({ id, action: "close" }).catch(() => {});
    };
  }, [id, report]);
  useEffect(() => {
    if (ready && address)
      void Classroom.searchBrowser({
        id,
        action: "navigate",
        url: address,
      }).catch(report);
  }, [ready, id, address, report]);
  useLayoutEffect(() => {
    if (!ready) return;
    const place = () => {
      const rect = slot.current?.getBoundingClientRect();
      if (!rect || hidden || !address || !rect.width || !rect.height) {
        void Classroom.searchBrowser({ id, action: "hide" }).catch(report);
        return;
      }
      void Classroom.searchBrowser({
        id,
        action: "layout",
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        viewportWidth: innerWidth,
      }).catch(report);
    };
    place();
    const observer = new ResizeObserver(place);
    if (slot.current) observer.observe(slot.current);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [ready, hidden, side, id, address, state.error, state.loading, report]);
  const navigate = (category: SearchKind, value: string) => {
    const term = value.trim();
    setKind(category);
    setSubmitted(term);
    const url = term ? searchAddress(category, term) : "";
    if (ready && url && url === address) {
      void Classroom.searchBrowser({ id, action: "navigate", url }).catch(
        report,
      );
    }
    setAddress(url);
  };
  const swap = () => {
    const next = side === "right" ? "left" : "right";
    try {
      localStorage.setItem("fcboard.search.side", next);
    } catch {}
    setSide(next);
  };
  return createPortal(
    <section
      className={`fc-integrated-search fc-search-on-${side}${
        hidden ? " fc-search-collapsed" : ""
      }`}
      role="dialog"
      aria-label={t("fcboard.search")}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape") onClose();
      }}
    >
      {hidden && (
        <button
          className="fc-search-restore"
          aria-label={t("fcboard.search")}
          onClick={onShow}
        >
          <img src={searchIcon} alt="" />
        </button>
      )}
      <aside className="fc-search-action-bar" hidden={hidden}>
        <button aria-label={t("fcboard.search_switch_side")} onClick={swap}>
          <img src={switchIcon} alt="" />
        </button>
        <button aria-label={t("fcboard.search_hide")} onClick={onHide}>
          <img src={hideIcon} alt="" />
        </button>
        {native() &&
          (["back", "forward", "reload"] as const).map((action, i) => (
            <button
              key={action}
              aria-label={t(`fcboard.search_${action}`)}
              disabled={
                !ready || !address || (action !== "reload" && !state[action])
              }
              onClick={() =>
                void Classroom.searchBrowser({ id, action }).catch(report)
              }
            >
              {["‹", "›", "⟳"][i]}
            </button>
          ))}
        <button aria-label={t("buttons.close")} onClick={onClose}>
          <img src={closeIcon} alt="" />
        </button>
      </aside>
      <div className="fc-search-content" hidden={hidden}>
        <form
          className="fc-search-input"
          onSubmit={(event) => {
            event.preventDefault();
            navigate("web", query);
          }}
        >
          <input
            aria-label={t("fcboard.search")}
            placeholder={t("fcboard.search_placeholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button
              type="button"
              aria-label={t("buttons.clear")}
              onClick={() => {
                setQuery("");
                navigate("web", "");
              }}
            >
              <img src={clearIcon} alt="" />
            </button>
          )}
          <button
            type="submit"
            aria-label={t("fcboard.search")}
            disabled={!query.trim()}
          >
            <img src={searchIcon} alt="" />
          </button>
        </form>
        <h3>
          <img src={kinds[kind][1]} alt="" />
          {t(kinds[kind][0])}
        </h3>
        {state.error && address && <span role="alert">{state.error}</span>}
        {state.loading && address && (
          <span role="status">{t("fcboard.search_loading")}</span>
        )}
        <div ref={slot} className="fc-search-results">
          {!address
            ? t("fcboard.search_empty")
            : !native() && (
                <iframe
                  title={t(kinds[kind][0])}
                  src={address}
                  sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
                />
              )}
        </div>
        {!native() && address && (
          <a href={address} target="_blank" rel="noreferrer">
            {t("fcboard.search_open_page")}
          </a>
        )}
        <nav>
          {(Object.keys(kinds) as SearchKind[])
            .filter((category) => category !== kind)
            .map((category) => (
              <button
                key={category}
                disabled={!submitted}
                onClick={() => navigate(category, submitted)}
              >
                <img src={kinds[category][1]} alt="" />
                {t(kinds[category][0])}
              </button>
            ))}
        </nav>
      </div>
    </section>,
    document.body,
  );
};

/** One in-app search surface shared by selected handwriting and typed queries. */
export const IntegratedSearch = () => {
  const [session, setSession] = useState<{
    id: number;
    keyword: string;
    visible: boolean;
  }>();
  const next = useRef(0);
  useEffect(() => {
    const stops = [
      classroomCommands.register(
        "search.open",
        "Browse Baidu web, image and video results inside the app; optional args.keyword, otherwise ask through the search input.",
        (args) => {
          if (
            args.keyword !== undefined &&
            (typeof args.keyword !== "string" || args.keyword.length > 10000)
          ) {
            throw Error(t("fcboard.invalid_style_parameters"));
          }
          if (args.keyword === undefined) {
            setSession((old) =>
              old
                ? { ...old, visible: true }
                : { id: ++next.current, keyword: "", visible: true },
            );
          } else {
            setSession({
              id: ++next.current,
              keyword: args.keyword as string,
              visible: true,
            });
          }
          return { open: true };
        },
      ),
      classroomCommands.register("search.close", "@internal", () =>
        setSession(undefined),
      ),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);
  return session ? (
    <SearchWindow
      key={session.id}
      onShow={() => setSession((old) => old && { ...old, visible: true })}
      keyword={session.keyword}
      hidden={!session.visible}
      onClose={() => setSession(undefined)}
      onHide={() => setSession((old) => old && { ...old, visible: false })}
    />
  ) : null;
};
