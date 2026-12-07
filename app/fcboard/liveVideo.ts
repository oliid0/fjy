// Keep the decoder's surface off screen and composite just one preview.
export const liveVideoSourceStyle = {
  position: "absolute",
  width: 1,
  height: 1,
  opacity: 0,
  pointerEvents: "none",
} as const;

export const paintLiveVideo = (
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  ready?: () => void,
) => {
  const context = canvas.getContext("2d");
  const videoFrames = typeof video.requestVideoFrameCallback === "function";
  let frame = 0;
  let lastTime = -1;
  const paint = () => {
    if (
      context &&
      !document.hidden &&
      video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
      video.videoWidth &&
      video.currentTime !== lastTime
    ) {
      const scale = Math.min(
        1,
        768 / Math.max(video.videoWidth, video.videoHeight),
      );
      const width = Math.round(video.videoWidth * scale);
      const height = Math.round(video.videoHeight * scale);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.drawImage(video, 0, 0, width, height);
      if (lastTime < 0) {
        ready?.();
      }
      lastTime = video.currentTime;
    }
    frame = videoFrames
      ? video.requestVideoFrameCallback(paint)
      : requestAnimationFrame(paint);
  };
  paint();
  return () => {
    if (videoFrames) {
      video.cancelVideoFrameCallback(frame);
    } else {
      cancelAnimationFrame(frame);
    }
  };
};
