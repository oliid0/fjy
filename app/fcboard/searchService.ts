import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { getLanguage, t } from "@fcboard/fcboard/i18n";

export const browserSearchTabs = {
  web: "fcboard.search_web",
  photo: "fcboard.search_images",
  video: "fcboard.search_videos",
} as const;

export const browserSearchEngine = (language: string) =>
  language.toLowerCase().startsWith("zh") ? "baidu" : "google";

export type BrowserSearchEngine = ReturnType<typeof browserSearchEngine>;

export const browserSearchUrl = (
  kind: keyof typeof browserSearchTabs,
  keyword: string,
  engine: BrowserSearchEngine,
) => {
  if (engine === "google") {
    const parameters = new URLSearchParams({ q: keyword });
    if (kind !== "web") {
      parameters.set("udm", kind === "photo" ? "2" : "7");
    }
    return `https://www.google.com/search?${parameters}`;
  }
  const photo = kind === "photo";
  const parameters = new URLSearchParams(
    kind === "web"
      ? { wd: keyword }
      : {
          word: keyword,
          pd: photo ? "image_content" : "video",
          tn: "vsearch",
          sa: "vs_tab",
          ms: "1",
          atn: photo ? "page" : "index",
        },
  );
  return `https://m.baidu.com${
    kind === "web" ? "/s" : "/sf/vsearch"
  }?${parameters}`;
};

export type SearchKind = "web" | "photo" | "video";
export type SearchHit = {
  url: string;
  title: string;
  image?: string;
  description?: string;
};
export type SearchGroups = Record<SearchKind, SearchHit[]>;
const emptyGroups = (): SearchGroups => ({ web: [], photo: [], video: [] });
const safeUrl = (value?: string | null) => {
  if (!value?.trim()) {
    return "";
  }
  try {
    const url = new URL(value, "https://www.baidu.com");
    return /^https?:$/.test(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname !== "/baidu.php"
      ? url.href
      : "";
  } catch {
    return "";
  }
};
const label = (element?: Element | null) =>
  element?.textContent?.trim().replace(/\s+/g, " ") || "";

export const extractBaidu = (html: string) => {
  const doc = document.createElement("template");
  doc.innerHTML = html;
  const groups = emptyGroups();
  const add = (kind: SearchKind, item: SearchHit) => {
    if (
      item.url &&
      item.title &&
      groups[kind].length < 8 &&
      !groups[kind].some((hit) => hit.url === item.url)
    ) {
      groups[kind].push(item);
    }
  };
  for (const card of doc.content.querySelectorAll(
    "#content_left > .c-container[mu]",
  )) {
    const heading = card.querySelector("h3 a");
    const title = label(heading);
    if (card.getAttribute("tpl") === "short_video") {
      const links = Array.from(card.querySelectorAll("a[href]"));
      for (const link of links) {
        const img = link.querySelector("img");
        if (!img) {
          continue;
        }
        const caption = links.find(
          (other) =>
            other !== link &&
            other.getAttribute("href") === link.getAttribute("href") &&
            label(other),
        );
        add("video", {
          url: safeUrl(link.getAttribute("href")),
          title: label(caption) || label(link),
          image: safeUrl(img.getAttribute("src")),
        });
      }
      continue;
    }
    const url = safeUrl(card.getAttribute("mu"));
    if (
      !heading ||
      !url ||
      !card.matches(".result, [tpl=sg_kg_entity_san], [tpl=guanfanghao_san]") ||
      new URL(url).hostname === "nourl.ubs.baidu.com"
    ) {
      continue;
    }
    add("web", {
      url,
      title,
      description: label(
        card.querySelector(".c-abstract,[class*=content-right]"),
      ).slice(0, 240),
    });
    const img = card.querySelector("img:not([class*=avatar])");
    const image = safeUrl(img?.getAttribute("src"));
    if (image) {
      add("photo", { url, title, image });
    }
  }
  return groups;
};

const request = async (url: string, signal: AbortSignal, html = false) => {
  signal.throwIfAborted();
  if (Capacitor.getPlatform() === "android") {
    const response = await CapacitorHttp.get({
      url,
      responseType: html ? "text" : "json",
      readTimeout: 8000,
      connectTimeout: 5000,
    });
    signal.throwIfAborted();
    if (response.status >= 200 && response.status < 300) {
      return response.data;
    }
  } else {
    const response = await fetch(url, { signal });
    if (response.ok) {
      return response.json();
    }
  }
  throw Error(t("fcboard.search_failed"));
};
export const searchBaidu = async (keyword: string, signal: AbortSignal) => {
  const url =
    Capacitor.getPlatform() === "android"
      ? "https://www.baidu.com/s?wd="
      : "/search/baidu?wd=";
  const data = await request(url + encodeURIComponent(keyword), signal, true);
  return extractBaidu(typeof data === "string" ? data : "");
};

type WikiPage = {
  index: number;
  title: string;
  fullurl?: string;
  imageinfo?: { descriptionurl: string; thumburl?: string }[];
};
export const searchPublicIndex = async (
  kind: SearchKind,
  keyword: string,
  signal: AbortSignal,
) => {
  const language = getLanguage().code.split("-")[0];
  const url = new URL(
    kind === "web"
      ? `https://${language}.wikipedia.org/w/api.php`
      : "https://commons.wikimedia.org/w/api.php",
  );
  url.search = new URLSearchParams({
    origin: "*",
    action: "query",
    format: "json",
    formatversion: "2",
    generator: "search",
    gsrlimit: "6",
    gsrsearch:
      kind === "web"
        ? keyword
        : `${keyword} filetype:${kind === "photo" ? "bitmap" : "video"}`,
    ...(kind === "web"
      ? { prop: "info", inprop: "url" }
      : {
          gsrnamespace: "6",
          prop: "imageinfo",
          iiprop: "url",
          iiurlwidth: "240",
        }),
  }).toString();
  const data = await request(url.href, signal);
  if (!data || data.error) {
    throw Error(t("fcboard.search_failed"));
  }
  const pages: WikiPage[] = data.query?.pages || [];
  return pages
    .sort((a, b) => a.index - b.index)
    .flatMap((page) => {
      const media = page.imageinfo?.[0];
      const url = safeUrl(page.fullurl || media?.descriptionurl);
      return url
        ? [
            {
              url,
              title: page.title.replace(/^File:/, ""),
              image: safeUrl(media?.thumburl),
            },
          ]
        : [];
    });
};
