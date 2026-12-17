import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.fcjy.fcboard",
  appName: "Fcboard",
  webDir:
    process.env.VITE_NATIVE_INFERENCE === "true" ? "build-android" : "build",
  // Keep the WebView and native ink surface in the same full-screen coordinates.
  plugins: { SystemBars: { insetsHandling: "disable" } },
  // PCM, image payloads and credentials must not be formatted into a log for
  // every native call. Debuggable WebView and surfaced errors remain available.
  android: { path: "../android", loggingBehavior: "none" },
};

export default config;
