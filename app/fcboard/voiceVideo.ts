/** Own the camera only while the microphone is live. */
export const voiceCamera = (signal: AbortSignal) => {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const canvas = document.createElement("canvas");
  let stream: MediaStream | undefined;
  const stop = () => {
    stream?.getTracks().forEach((track) => track.stop());
    video.srcObject = null;
  };
  signal.addEventListener("abort", stop, { once: true });
  let ready: Promise<boolean> | undefined;
  const start = async () => {
    if (signal.aborted || !navigator.mediaDevices?.getUserMedia) {
      return false;
    }
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: { ideal: "environment" },
        width: { ideal: 960 },
        height: { ideal: 720 },
      },
    });
    if (signal.aborted) {
      stop();
      return false;
    }
    video.srcObject = stream;
    await video.play();
    return !signal.aborted;
  };
  return async (waitForCamera = true) => {
    // Seeduplex can operate the board without opening the physical camera.
    ready ??= start().catch(() => {
      stop();
      return false;
    });
    if (
      (waitForCamera && !(await ready)) ||
      signal.aborted ||
      !video.videoWidth ||
      video.readyState < 2
    ) {
      return "";
    }
    const scale = Math.min(
      1,
      960 / Math.max(video.videoWidth, video.videoHeight),
    );
    const width = Math.round(video.videoWidth * scale);
    const height = Math.round(video.videoHeight * scale);
    if (canvas.width !== width) {
      canvas.width = width;
    }
    if (canvas.height !== height) {
      canvas.height = height;
    }
    canvas
      .getContext("2d")!
      .drawImage(video, 0, 0, canvas.width, canvas.height);
    let image = canvas.toDataURL("image/jpeg", 0.72);
    if (image.length > 256023) {
      image = canvas.toDataURL("image/jpeg", 0.48);
    }
    return image;
  };
};
