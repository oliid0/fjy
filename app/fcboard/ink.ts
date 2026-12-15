import { Capacitor } from "@capacitor/core";
import { useEffect, useState } from "react";

import type { UIOptions } from "@fcboard/fcboard/types";

const displayInkProfile = (): UIOptions["inkProfile"] => {
  if (!Capacitor.isNativePlatform()) {
    return undefined;
  }
  const dpr = window.devicePixelRatio;
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  return {
    hardPenWidth: 4 / scale,
    brushPenWidth: 15 / scale,
    eraserSize: 150 / scale,
    // Paike stores calibration diameters in panel pixels. HTool applies
    // 2/3 to the palm sample and 4/5 to pen samples before hit testing.
    factoryThresholds: { palm: 120, fine: 0.5, thick: 5.8 },
    palmThreshold: 80 / scale,
    fineThreshold: 0.4 / scale,
    thickThreshold: (5.8 * 0.8) / scale,
    penWidthMax: 40,
  };
};

export const useDeviceInkProfile = () => {
  const [profile, setProfile] = useState(displayInkProfile);
  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      return;
    }
    let dpr = window.devicePixelRatio;
    let media = window.matchMedia?.(`(resolution: ${dpr}dppx)`);
    const updateDensity = () => {
      const next = window.devicePixelRatio;
      if (next === dpr) {
        return;
      }
      media?.removeEventListener?.("change", updateDensity);
      dpr = next;
      media = window.matchMedia?.(`(resolution: ${dpr}dppx)`);
      media?.addEventListener?.("change", updateDensity);
      setProfile(displayInkProfile());
    };
    media?.addEventListener?.("change", updateDensity);
    window.addEventListener("resize", updateDensity);
    return () => {
      media?.removeEventListener?.("change", updateDensity);
      window.removeEventListener("resize", updateDensity);
    };
  }, []);
  return profile;
};
