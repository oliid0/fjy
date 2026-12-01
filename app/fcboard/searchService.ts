export type SearchKind = "web" | "photo" | "video";

export const searchAddress = (kind: SearchKind, keyword: string) => {
  const url = new URL(
    {
      web: "https://www.baidu.com/s",
      photo: "https://image.baidu.com/i?tn=baiduimage",
      video: "https://www.baidu.com/sf/vsearch?pd=video&tn=vsearch",
    }[kind],
  );
  url.searchParams.set(kind === "photo" ? "word" : "wd", keyword.trim());
  return url.href;
};
