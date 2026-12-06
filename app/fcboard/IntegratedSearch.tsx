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
import {
  browserSearchEngine,
  browserSearchUrl,
  searchBaidu,
  searchPublicIndex,
} from "./searchService";
import switchIcon from "./factory-search-icons/switch.svg";
import hideIcon from "./factory-search-icons/hide.svg";
import closeIcon from "./factory-search-icons/close.svg";
import clearIcon from "./factory-search-icons/clear.svg";
import searchIcon from "./factory-search-icons/search.svg";
import wordIcon from "./factory-search-icons/word.svg";
import photoIcon from "./factory-search-icons/photo.svg";
import videoIcon from "./factory-search-icons/video.svg";
import "./IntegratedSearch.scss";

import type { SearchKind, SearchHit } from "./searchService";

const native = () => Capacitor.getPlatform() === "android";
const kinds = {
  web: ["fcboard.search_web", wordIcon],
  photo: ["fcboard.search_images", photoIcon],
  video: ["fcboard.search_videos", videoIcon],
} as const;
type SearchRequest = { keyword: string };

const SearchWindow = ({
  request,
  hidden,
  onShow,
  onClose,
  onHide,
}: {
  request: SearchRequest;
  hidden: boolean;
  onShow: () => void;
  onClose: () => void;
  onHide: () => void;
}) => {
  const { langCode } = useI18n();
  const provider = browserSearchEngine(langCode);
  const [category, setCategory] = useState<SearchKind>("web");
  const [sessionId] = useState(() => crypto.randomUUID());
  const [query, setQuery] = useState(request.keyword);
  const [submitted, setSubmitted] = useState(request.keyword.trim());
  const [revision, refresh] = useState(0);
  const [results, setResults] = useState<
    Partial<Record<SearchKind, SearchHit[] | Error>>
  >({});
  const [navigation, setNavigation] = useState(() => ({
    url:
      native() && submitted ? browserSearchUrl("web", submitted, provider) : "",
    version: 0,
  }));
  const [detail, setDetail] = useState(!!navigation.url);
  const id = navigation.url ? sessionId : "";
  const address = detail ? navigation.url : "";
  useEffect(() => {
    setResults({});
    if (!submitted || native()) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(t("fcboard.search_failed"))),
      20000,
    );
    let active = true;
    const source = searchBaidu(submitted, controller.signal).catch(
      () => undefined,
    );
    void Promise.all(
      (Object.keys(kinds) as SearchKind[]).map(async (category) => {
        let hits: SearchHit[] | Error;
        try {
          const extracted = (await source)?.[category];
          hits = extracted?.length
            ? extracted
            : await searchPublicIndex(category, submitted, controller.signal);
        } catch {
          hits = new Error(t("fcboard.search_failed"));
        }
        if (active) {
          setResults((prev) => ({ ...prev, [category]: hits }));
        }
      }),
    ).finally(() => clearTimeout(timer));
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [submitted, revision]);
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
  const [readyId, setReady] = useState("");
  const ready = Boolean(id && readyId === id);
  const report = useCallback((error: unknown) => {
    setState((previous) => ({
      ...previous,
      loading: false,
      error: String(error),
    }));
  }, []);
  useEffect(() => {
    if (!native() || !id) {
      return;
    }
    let active = true;
    const listener = Classroom.addListener("searchBrowserState", (event) => {
      if (!active || event.id !== id) {
        return;
      }
      setState(event);
    });
    void listener
      .then(async () => {
        if (!active) {
          return;
        }
        await Classroom.searchBrowser({ id, action: "open" });
        if (active) {
          setReady(id);
        }
      })
      .catch((error) => {
        if (active) {
          report(error);
        }
      });
    return () => {
      active = false;
      void listener.then((handle) => handle.remove()).catch(() => {});
      void Classroom.searchBrowser({ id, action: "close" }).catch(() => {});
    };
  }, [id, report]);
  useEffect(() => {
    if (ready && navigation.url) {
      void Classroom.searchBrowser({
        id,
        action: "navigate",
        url: navigation.url,
      }).catch(report);
    }
  }, [ready, id, navigation, report]);
  useLayoutEffect(() => {
    if (!ready) {
      return;
    }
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
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(place);
    if (slot.current) {
      observer?.observe(slot.current);
    }
    window.visualViewport?.addEventListener("resize", place);
    window.addEventListener("resize", place);
    return () => {
      observer?.disconnect();
      window.visualViewport?.removeEventListener("resize", place);
      window.removeEventListener("resize", place);
    };
  }, [ready, hidden, side, id, address, state.error, state.loading, report]);
  const navigate = useCallback(
    (value: string, kind: SearchKind = "web") => {
      const keyword = value.trim();
      setSubmitted(keyword);
      setCategory(kind);
      const url =
        native() && keyword ? browserSearchUrl(kind, keyword, provider) : "";
      setDetail(!!url);
      setNavigation((previous) => ({ url, version: previous.version + 1 }));
      refresh((n) => n + 1);
    },
    [provider],
  );
  const open = (url: string) => {
    setDetail(true);
    setNavigation((previous) => ({ url, version: previous.version + 1 }));
  };
  const control = (action: "back" | "forward" | "reload") => {
    if (!detail) {
      if (action === "forward") {
        setDetail(true);
      }
      if (action === "reload") {
        refresh((n) => n + 1);
      }
    } else if (action === "back" && (!native() || !state.back)) {
      setDetail(false);
    } else if (native()) {
      void Classroom.searchBrowser({ id, action }).catch(report);
    } else if (action === "reload") {
      open(address);
    }
  };
  const previousRequest = useRef(request);
  useEffect(() => {
    if (request !== previousRequest.current) {
      previousRequest.current = request;
      setQuery(request.keyword);
      navigate(request.keyword);
    }
  }, [navigate, request]);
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
        if (event.key === "Escape") {
          onClose();
        }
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
        {(["back", "forward", "reload"] as const).map((action, i) => (
          <button
            key={action}
            aria-label={t(`fcboard.search_${action}`)}
            disabled={
              action === "back"
                ? !detail || (native() && !state.back)
                : action === "forward"
                ? detail
                  ? !native() || !state.forward
                  : !navigation.url
                : !submitted
            }
            onClick={() => control(action)}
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
            navigate(query);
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
                navigate("");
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
        {native() && detail && (
          <div
            className="fc-search-tabs"
            role="group"
            aria-label={t("fcboard.search")}
          >
            {(Object.keys(kinds) as SearchKind[]).map((kind) => (
              <button
                key={kind}
                type="button"
                aria-pressed={kind === category}
                onClick={() => navigate(submitted, kind)}
              >
                <img src={kinds[kind][1]} alt="" />
                {t(kinds[kind][0])}
              </button>
            ))}
          </div>
        )}
        {detail && state.error && <span role="alert">{state.error}</span>}
        {detail && state.loading && (
          <span role="status">{t("fcboard.search_loading")}</span>
        )}
        <div className="fc-search-results" hidden={detail}>
          {!submitted
            ? t("fcboard.search_empty")
            : (Object.keys(kinds) as SearchKind[]).map((category) => {
                const rows = results[category];
                return (
                  <section key={category} aria-label={t(kinds[category][0])}>
                    <h3>
                      <img src={kinds[category][1]} alt="" />
                      {t(kinds[category][0])}
                    </h3>
                    {!rows ? (
                      <span role="status">{t("fcboard.search_loading")}</span>
                    ) : rows instanceof Error ? (
                      <span role="alert">{rows.message}</span>
                    ) : !rows.length ? (
                      t("fcboard.search_empty")
                    ) : (
                      <div
                        className={
                          category === "web"
                            ? "fc-search-links"
                            : "fc-search-media"
                        }
                      >
                        {rows.map((row) => (
                          <a
                            key={row.url}
                            href={row.url}
                            onClick={(event) => {
                              event.preventDefault();
                              open(row.url);
                            }}
                          >
                            {row.image && (
                              <img src={row.image} loading="lazy" alt="" />
                            )}
                            <span>{row.title}</span>
                            {row.description && (
                              <small>{row.description}</small>
                            )}
                          </a>
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
        </div>
        <div ref={slot} className="fc-search-results" hidden={!detail}>
          {!native() && navigation.url && (
            <iframe
              key={navigation.version}
              title={t("fcboard.search_open_page")}
              src={navigation.url}
              sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
            />
          )}
        </div>
        {detail && !native() && (
          <a href={address} target="_blank" rel="noreferrer">
            {t("fcboard.search_open_page")}
          </a>
        )}
      </div>
    </section>,
    document.body,
  );
};

/** One in-app search surface shared by selected handwriting and typed queries. */
export const IntegratedSearch = () => {
  const [session, setSession] = useState<{
    request: SearchRequest;
    visible: boolean;
  }>();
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
          const keyword = args.keyword;
          setSession((previous) => ({
            request:
              typeof keyword === "string"
                ? { keyword }
                : previous?.request ?? { keyword: "" },
            visible: true,
          }));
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
      onShow={() => setSession((old) => old && { ...old, visible: true })}
      request={session.request}
      hidden={!session.visible}
      onClose={() => setSession(undefined)}
      onHide={() => setSession((old) => old && { ...old, visible: false })}
    />
  ) : null;
};
