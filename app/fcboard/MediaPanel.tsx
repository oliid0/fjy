import { FloatingToolPanel } from "./FloatingToolPanel";

import type { ComponentProps } from "react";

export function MediaPanel({
  className,
  children,
  height = 490,
  ...props
}: ComponentProps<typeof FloatingToolPanel>) {
  return (
    <FloatingToolPanel
      {...props}
      height={height}
      className={`fc-media-panel ${className || ""}`}
    >
      <div className="fc-media-content">{children}</div>
    </FloatingToolPanel>
  );
}
