import { xbhToolbarIcons } from "../packages/fcboard/components/xbhToolbarIcons";

// Rasterize the fixed toolbar geometry once during Android packaging. Keep the
// original SVG for gradients, dynamic pen tips, previews and unsupported engines.
export const toolbar = [
  "menu",
  "previous",
  "next",
  "add",
  "split",
  "collaboration",
  "penBodyItalic",
  "eraser",
  "select",
  "shape",
  "toolbox",
  "single",
  "multi",
  "undo",
  "redo",
  "cutover",
  "show",
  "hide",
] as const;

const penMenu = [
  "penThinHead",
  "penThickHead",
  "penCommonBody",
  "penBrushBody",
  "penDashedBody",
  "penMarkerBody",
  "penRainbowBody",
  "penTextBody",
  "penCalculationBody",
  "penLanguageBody",
  "penFunctionBody",
  "penShapeBody",
  "penLaserBody",
  "penMagicBody",
  "penNormalNib",
  "penInkNib",
  "penMarkerNib",
  "penLaserNib",
  "penMagicNib",
] as const;

export const toolbarImages = async () => {
  const { default: sharp } = await import("sharp");
  const icons = [
    ...toolbar.map((name) => ({ name, scope: ".fc-unified-toolbar" })),
    ...penMenu.map((name) => ({ name, scope: ".fc-pen-properties" })),
  ];
  const rules = await Promise.all(
    icons.map(async ({ name, scope }) => {
      const { viewBox, body } = xbhToolbarIcons[name];
      const [, , width, height] = viewBox.split(" ").map(Number);
      const size = scope === ".fc-unified-toolbar" ? 84 : 102;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${Math.round(
        (size * height) / width,
      )}" viewBox="${viewBox}" color="black">${body}</svg>`;
      const png = await sharp(Buffer.from(svg)).png().toBuffer();
      const image = `url("data:image/png;base64,${png.toString("base64")}")`;
      const paint = body.includes("currentColor")
        ? `background-color: currentColor; -webkit-mask: ${image} center / contain no-repeat;`
        : `background: ${image} center / contain no-repeat;`;
      const vector = `.app .fcboard ${scope} svg[data-fc-icon="${name}"]`;
      const icon =
        scope === ".fc-unified-toolbar"
          ? `:is(${vector},svg[data-fc-raster="${name}"])`
          : vector;
      return `${icon} { ${paint} } ${icon} > * { display: none; }`;
    }),
  );
  return `@supports (-webkit-mask-image: none) { ${rules.join("\n")} }`;
};
