import { searchAddress } from "./searchService";

it.each([
  ["web", "www.baidu.com", "/s", "wd"],
  ["photo", "image.baidu.com", "/i", "word"],
  ["video", "www.baidu.com", "/sf/vsearch", "wd"],
] as const)(
  "opens the %s search page with the original keyword",
  (kind, host, path, param) => {
    const url = new URL(searchAddress(kind, "  字 & C++  "));
    expect(url.origin).toBe("https://" + host);
    expect(url.pathname).toBe(path);
    expect(url.searchParams.get(param)).toBe("字 & C++");
  },
);
