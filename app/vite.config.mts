import path from "path";
import { cp, copyFile } from "node:fs/promises";
import { createRequire } from "node:module";

import { defineConfig, loadEnv, normalizePath } from "vite";
import react from "@vitejs/plugin-react";
import svgrPlugin from "vite-plugin-svgr";
import { ViteEjsPlugin } from "vite-plugin-ejs";
import { VitePWA } from "vite-plugin-pwa";
import checker from "vite-plugin-checker";
import { createHtmlPlugin } from "vite-plugin-html";
import Sitemap from "vite-plugin-sitemap";

import { resourceAssetAliases } from "../config/resourceAssets.mjs";
import { assertClientRuntimeBoundary } from "../config/clientRuntimeBoundary";
import {
  assertNativeInferenceBoundary,
  isBrowserInferenceImport,
} from "../config/nativeInferenceBoundary";
import { isolatePptxFileReader } from "../config/pptxRuntimeBoundary";

import { woff2BrowserPlugin } from "../scripts/woff2/woff2-vite-plugins";
const require = createRequire(import.meta.url);

export default defineConfig(({ mode, command }) => {
  const nativeInference = process.env.VITE_NATIVE_INFERENCE === "true";
  const publicAssets = path.resolve(__dirname, "../public");
  const markdownAssets = path.dirname(require.resolve("vditor"));
  // To load .env variables
  const envDir = path.resolve(__dirname, "../config");
  const envVars = loadEnv(mode, envDir);
  // https://vitejs.dev/config/
  return {
    define: {
      // The installed browser DOC/RTF converter checks global.Blob on export.
      global: "globalThis",
      "import.meta.env.VITE_NATIVE_INFERENCE": JSON.stringify(
        nativeInference ? "true" : "false",
      ),
      "import.meta.env.VITE_MARKDOWN_ASSET_ROOT": JSON.stringify(
        command === "serve"
          ? `/@fs/${normalizePath(path.dirname(markdownAssets)).replace(
              /^\//,
              "",
            )}`
          : "",
      ),
    },
    server: {
      port: Number(envVars.VITE_APP_PORT || 3000),
      // open the browser
      open: true,
    },
    envDir,
    worker: { format: "es" },
    resolve: {
      alias: [
        ...resourceAssetAliases,
        {
          find: /^@fcboard\/common$/,
          replacement: path.resolve(
            __dirname,
            "../packages/common/src/index.ts",
          ),
        },
        {
          find: /^@fcboard\/common\/(.*?)/,
          replacement: path.resolve(__dirname, "../packages/common/src/$1"),
        },
        {
          find: /^@fcboard\/element$/,
          replacement: path.resolve(
            __dirname,
            "../packages/element/src/index.ts",
          ),
        },
        {
          find: /^@fcboard\/element\/(.*?)/,
          replacement: path.resolve(__dirname, "../packages/element/src/$1"),
        },
        {
          find: /^@fcboard\/fcboard$/,
          replacement: path.resolve(__dirname, "../packages/fcboard/index.tsx"),
        },
        {
          find: /^@fcboard\/fcboard\/(.*?)/,
          replacement: path.resolve(__dirname, "../packages/fcboard/$1"),
        },
        {
          find: /^@fcboard\/math$/,
          replacement: path.resolve(__dirname, "../packages/math/src/index.ts"),
        },
        {
          find: /^@fcboard\/math\/(.*?)/,
          replacement: path.resolve(__dirname, "../packages/math/src/$1"),
        },
        {
          find: /^@fcboard\/utils$/,
          replacement: path.resolve(
            __dirname,
            "../packages/utils/src/index.ts",
          ),
        },
        {
          find: /^@fcboard\/utils\/(.*?)/,
          replacement: path.resolve(__dirname, "../packages/utils/src/$1"),
        },
      ],
    },
    build: {
      outDir: nativeInference ? "build-android" : "build",
      copyPublicDir: !nativeInference,
      rollupOptions: {
        external: nativeInference ? isBrowserInferenceImport : [],
        input: {
          app: path.resolve(__dirname, "index.html"),
          ...(nativeInference
            ? { vote: path.resolve(__dirname, "vote.html") }
            : {}),
        },
        output: {
          // Keep shared geometry dependencies out of inference chunks. Otherwise
          // the UI's clipper-lib import also initializes OpenCV's embedded WASM.
          onlyExplicitManualChunks: true,
          assetFileNames(chunkInfo) {
            if (chunkInfo?.name?.endsWith(".woff2")) {
              const family = chunkInfo.name.split("-")[0];
              return `fonts/${family}/[name][extname]`;
            }

            return "assets/[name]-[hash][extname]";
          },
          // Creating separate chunk for locales except for en and percentages.json so they
          // can be cached at runtime and not merged with
          // app precache. en.json and percentages.json are needed for first load
          // or fallback hence not clubbing with locales so first load followed by offline mode works fine. This is how CRA used to work too.
          manualChunks(id) {
            if (
              !nativeInference &&
              (id.includes("@paddleocr/paddleocr-js") ||
                id.includes("@techstark/opencv-js") ||
                id.includes("onnxruntime-web"))
            ) {
              return "fcboard-ocr.chunk";
            }
            if (id.includes("/node_modules/mathjs/")) {
              return "fcboard-math";
            }
            if (id.includes("/node_modules/nerdamer/")) {
              return "fcboard-symbolic";
            }
            if (
              id.includes("packages/fcboard/locales/") &&
              !(nativeInference && id.includes("/locales/data/")) &&
              id.match(/en.json|percentages.json/) === null
            ) {
              const index = id.indexOf("locales/");
              // Taking the substring after "locales/"
              return `locales/${id.substring(index + 8)}`;
            }

            if (id.includes("@excalidraw/mermaid-to-excalidraw")) {
              return "mermaid-to-fcboard";
            }

            if (id.includes("@codemirror/") || id.includes("@lezer/")) {
              return "codemirror.chunk";
            }
          },
        },
      },
      sourcemap: !nativeInference && envVars.VITE_APP_DISABLE_SENTRY !== "true",
      // Keep small toolbar vectors/sprites in their owning bundle, ready at first paint.
      assetsInlineLimit: 8192,
    },
    plugins: [
      {
        name: "fcboard-pptx-browser-globals",
        enforce: "pre",
        transform(code, id) {
          if (id.split("?")[0].endsWith("/pptxviewjs/dist/PptxViewJS.es.js")) {
            return { code: isolatePptxFileReader(code), map: null };
          }
        },
      },
      {
        name: "fcboard-client-runtime-boundary",
        apply: "build",
        buildStart() {
          if (nativeInference) {
            this.emitFile({
              type: "chunk",
              id: path.resolve(__dirname, "fcboard/overlayOrb.tsx"),
              fileName: "assets/voice-orb.js",
            });
          }
        },
        async writeBundle(options) {
          if (options.dir) {
            const target = path.join(options.dir, "vditor/dist");
            const unusedMathEngine = path.join(markdownAssets, "js", "mathjax");
            await Promise.all(
              ["css", "images", "js", "index.css", "index.min.js"].map((name) =>
                cp(path.join(markdownAssets, name), path.join(target, name), {
                  recursive: true,
                  // The Markdown editor uses KaTeX. Quiz and board MathJax are separate imports.
                  filter: (source) =>
                    !nativeInference || source !== unusedMathEngine,
                }),
              ),
            );
          }
          if (nativeInference && options.dir) {
            const output = options.dir;
            await Promise.all([
              ...[
                "factory-resources",
                "fcboard.svg",
                "favicon-32x32.png",
                "favicon-16x16.png",
                "favicon.ico",
                "apple-touch-icon.png",
                "fc-pcm-worklet.js",
              ].map((name) =>
                cp(path.join(publicAssets, name), path.join(output, name), {
                  recursive: true,
                }),
              ),
              // Retire registrations made by old APKs at their existing URL.
              copyFile(
                path.join(publicAssets, "service-worker.js"),
                path.join(output, "sw.js"),
              ),
            ]);
          }
        },
        generateBundle(_options, bundle) {
          assertClientRuntimeBoundary(bundle);
          if (nativeInference) {
            assertNativeInferenceBoundary(bundle);
          }
        },
      },
      !nativeInference &&
        Sitemap({
          hostname: "http://www.fcjyboard.com",
          outDir: "build",
          changefreq: "monthly",
          // its static in public folder
          generateRobotsTxt: false,
        }),
      woff2BrowserPlugin(nativeInference),
      react(),
      // CI checks types/lint separately; packaging must not spawn duplicate checkers.
      command === "serve" &&
        checker({
          typescript: true,
          eslint:
            envVars.VITE_APP_ENABLE_ESLINT === "false"
              ? undefined
              : { lintCommand: 'eslint "./**/*.{js,ts,tsx}"' },
          overlay: {
            initialIsOpen: envVars.VITE_APP_COLLAPSE_OVERLAY === "false",
            badgeStyle: "margin-bottom: 4rem; margin-left: 1rem",
          },
        }),
      svgrPlugin(),
      ViteEjsPlugin(),
      VitePWA({
        disable: nativeInference,
        registerType: "autoUpdate",
        devOptions: {
          /* set this flag to true to enable in Development mode */
          enabled: envVars.VITE_APP_ENABLE_PWA === "true",
        },

        workbox: {
          // don't precache fonts, locales and separate chunks
          globIgnores: [
            "**/ocr/**",
            "**/local-models/**",
            // The SDK also emits its default worker/runtime, but localOcr uses
            // the checksum-pinned /ocr/ copies. Never download these duplicates
            // during service-worker installation.
            "**/worker-entry-*.js",
            "**/ort-wasm-*",
            "fonts.css",
            "**/locales/**",
            "service-worker.js",
            "**/*.chunk-*.js",
            // CodeMirrorEditor can't be assigned a `.chunk` name via
            // manualChunks because Rollup would hoist shared deps (React)
            // via a static import from the main bundle, defeating lazy
            // loading. So we exclude it by name instead.
            "**/CodeMirrorEditor-*.js",
            "**/vditor/**",
          ],
          runtimeCaching: [
            {
              urlPattern: ({ url }) =>
                url.origin === self.location.origin &&
                url.pathname.includes("/vditor/dist/"),
              handler: "StaleWhileRevalidate",
              options: {
                cacheName: "fcboard-markdown-editor",
                expiration: {
                  maxEntries: 120,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
              },
            },
            {
              urlPattern: ({ url }) =>
                url.origin === self.location.origin &&
                url.pathname.includes("/ocr/"),
              handler: "CacheFirst",
              options: {
                cacheName: "fcboard-ocr-0.4.2",
                expiration: {
                  maxEntries: 12,
                  maxAgeSeconds: 60 * 60 * 24 * 90,
                },
              },
            },
            {
              urlPattern: new RegExp(".+.woff2"),
              handler: "CacheFirst",
              options: {
                cacheName: "fonts",
                expiration: {
                  maxEntries: 1000,
                  maxAgeSeconds: 60 * 60 * 24 * 90, // 90 days
                },
                cacheableResponse: {
                  // 0 to cache "opaque" responses from cross-origin requests (i.e. CDN)
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: new RegExp("fonts.css"),
              handler: "StaleWhileRevalidate",
              options: {
                cacheName: "fonts",
                expiration: {
                  maxEntries: 50,
                },
              },
            },
            {
              urlPattern: new RegExp("locales/[^/]+.js"),
              handler: "CacheFirst",
              options: {
                cacheName: "locales",
                expiration: {
                  maxEntries: 50,
                  maxAgeSeconds: 60 * 60 * 24 * 30, // <== 30 days
                },
              },
            },
            {
              urlPattern: new RegExp("(.chunk-.+|CodeMirrorEditor-.+)\\.js"),
              handler: "CacheFirst",
              options: {
                cacheName: "chunk",
                expiration: {
                  maxEntries: 50,
                  maxAgeSeconds: 60 * 60 * 24 * 90, // <== 90 days
                },
              },
            },
          ],
          // Precache the measured 6.32 MB UI bundle (including first-paint SVGs)
          // and the 5.15 MB Office engine. Model/worker exclusions stay above.
          maximumFileSizeToCacheInBytes: 8 * 1024 ** 2,
        },
        manifest: {
          short_name: "Fcboard",
          name: "Fcboard",
          description: "Interactive whiteboard for teaching and meetings.",
          icons: [
            {
              src: "fcboard.svg",
              sizes: "any",
              type: "image/svg+xml",
              purpose: "any",
            },
            {
              src: "android-chrome-192x192.png",
              sizes: "192x192",
              type: "image/png",
              purpose: "any",
            },
            {
              src: "android-chrome-512x512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "any",
            },
            {
              src: "maskable_icon_x192.png",
              sizes: "192x192",
              type: "image/png",
              purpose: "maskable",
            },
            {
              src: "maskable_icon_x512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "maskable",
            },
          ],
          start_url: "/",
          id: "fcboard",
          display: "standalone",
          theme_color: "#121212",
          background_color: "#ffffff",
          file_handlers: [
            {
              action: "/",
              accept: {
                "application/vnd.fcboard+json": [".fcboard"],
              },
            },
          ],
          share_target: {
            action: "/web-share-target",
            method: "POST",
            enctype: "multipart/form-data",
            params: {
              files: [
                {
                  name: "file",
                  accept: [
                    "application/vnd.fcboard+json",
                    "application/json",
                    ".fcboard",
                  ],
                },
              ],
            },
          },
        },
      }),
      createHtmlPlugin({
        minify: true,
      }),
    ],
    publicDir: publicAssets,
  };
});
