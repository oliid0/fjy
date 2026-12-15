import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import catalogue from "./factory-resources.json";

it("ships every referenced local resource and retains native subjects and online experiments", () => {
  const ids = catalogue.items.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(new Set(catalogue.items.map((item) => item.category))).toEqual(
    new Set([
      "math",
      "physics",
      "chemistry",
      "biology",
      "geography_weather",
      "web",
      "other",
    ]),
  );
  for (const item of catalogue.items) {
    if (item.category === "web") {
      expect(Reflect.get(item, "cover")).toBeTruthy();
    }
    for (const asset of [
      Reflect.get(item, "asset"),
      Reflect.get(item, "cover"),
    ].filter((asset): asset is string => typeof asset === "string")) {
      const file = path.resolve("public", asset.slice(1));
      expect(existsSync(file)).toBe(true);
      if (asset.endsWith(".svg")) {
        expect(readFileSync(file, "utf8")).toContain("<path ");
        continue;
      }
      expect(Array.from(readFileSync(file).subarray(0, 8))).toEqual([
        137, 80, 78, 71, 13, 10, 26, 10,
      ]);
    }
    const url = Reflect.get(item, "url");
    if (url) {
      expect([
        "phet.colorado.edu",
        "www.baidu.com",
        "www.zxxk.com",
        "www.geogebra.org",
      ]).toContain(new URL(url).hostname);
    }
  }
});
