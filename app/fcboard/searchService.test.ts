import { extractBaidu } from "./searchService";

it("extracts organic cards, thumbnails and individual video links, excluding promotions and controls", () => {
  const results = extractBaidu(`<main id="content_left">
    <div><h3><a href="/baidu.php?url=ad">promotion</a></h3></div>
    <div class="result c-container" tpl="www_index" mu="https://example.org/lesson"><h3><a href="/link">Lesson</a></h3><img src="https://example.org/image.jpg"></div>
    <div class="result-op c-container" tpl="short_video" mu="http://3108.lightapp.baidu.com/lesson"><a href="/link?url=video"><img src="https://example.org/video.jpg">04:54</a><a href="/link?url=video">Film</a></div>
    <div class="c-container" mu="javascript:alert(1)"><h3><a>invalid</a></h3></div></main>`);
  expect(results.web.map((hit) => hit.title)).toEqual(["Lesson"]);
  expect(results.photo.map((hit) => hit.image)).toEqual([
    "https://example.org/image.jpg",
  ]);
  expect(results.video).toEqual([
    {
      title: "Film",
      url: "https://www.baidu.com/link?url=video",
      image: "https://example.org/video.jpg",
    },
  ]);
});
