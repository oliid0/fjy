import { gatherPeerIce, hostPeer } from "./peerSignaling.js";

const pipe = window.FcboardPeer;
const invoke = (method, args = {}) => {
  const response = JSON.parse(pipe.request(method, JSON.stringify(args)));
  if (response.error) {
    throw new Error(response.error);
  }
  return response;
};
const init = invoke("init");
const controller = new AbortController();
const report = (event) => invoke("event", event);

let retry;
const restart = () => {
  if (retry !== undefined || controller.signal.aborted) {
    return;
  }
  retry = setTimeout(() => {
    retry = undefined;
    void project().catch(projectionUnavailable);
  }, 4000);
};

const projectionUnavailable = () => {
  if (!controller.signal.aborted && retry === undefined) {
    report({ kind: "offline", state: "error", url: "" });
    restart();
  }
};

async function project() {
  const video = document.querySelector("video");
  let peer;
  let timeout;
  const state = { url: "" };
  const close = () => {
    clearTimeout(timeout);
    peer?.close();
    peer = undefined;
    video.srcObject = null;
  };
  const disconnected = (reason) => {
    close();
    if (reason) {
      report({ kind: "state", state: reason, url: state.url });
    }
  };
  const room = await hostPeer(
    init.origin,
    "cast",
    async (message) => {
      if (message.kind === "left" || message.kind === "offline") {
        if (message.kind === "offline") {
          close();
          controller.signal.removeEventListener("abort", close);
          projectionUnavailable();
        } else {
          disconnected("waiting");
        }
        return;
      }
      if (message.kind !== "offer" && message.kind !== "restart") {
        return;
      }
      try {
        if (message.kind === "offer") {
          close();
          peer = new RTCPeerConnection({ iceServers: [] });
          const current = peer;
          const stream = new MediaStream();
          const dims = () => {
            if (peer !== current || !video.videoWidth || !video.videoHeight) {
              return;
            }
            clearTimeout(timeout);
            report({
              kind: "state",
              state: "connected",
              url: state.url,
              width: video.videoWidth,
              height: video.videoHeight,
            });
          };
          report({ kind: "state", state: "connecting", url: state.url });
          timeout = setTimeout(() => {
            room.disconnect();
            disconnected("waiting");
          }, 22000);
          current.ontrack = ({ track }) => {
            if (peer !== current) {
              return;
            }
            stream.addTrack(track);
            if (track.kind === "video") {
              track.onended = () => {
                if (peer === current) {
                  room.disconnect();
                  disconnected("waiting");
                }
              };
            }
            if (video.srcObject !== stream) {
              video.srcObject = stream;
              void video.play().catch(() => {
                if (peer === current) {
                  room.disconnect();
                  disconnected("waiting");
                }
              });
            }
          };
          video.onplaying = dims;
          video.onresize = () => {
            if (!video.paused) {
              dims();
            }
          };
          current.onconnectionstatechange = () => {
            if (
              peer === current &&
              ["failed", "disconnected"].includes(current.connectionState)
            ) {
              clearTimeout(timeout);
              timeout = setTimeout(() => {
                room.disconnect();
                disconnected("waiting");
              }, 25000);
            }
          };
        }
        const current = peer;
        if (!current) {
          return;
        }
        await current.setRemoteDescription({ type: "offer", sdp: message.sdp });
        await current.setLocalDescription(await current.createAnswer());
        await gatherPeerIce(current);
        if (current === peer && current.localDescription) {
          room.send({ kind: "answer", sdp: current.localDescription.sdp });
        }
      } catch {
        room.disconnect();
        disconnected("waiting");
      }
    },
    controller.signal,
  );
  state.url = room.url;
  report({ kind: "state", state: "waiting", url: state.url });
  window.fcboardPeerCommand = (method) => {
    if (method === "disconnect") {
      room.disconnect();
      disconnected("waiting");
    }
  };
  controller.signal.addEventListener("abort", close, { once: true });
}

window.addEventListener(
  "pagehide",
  () => {
    controller.abort();
    clearTimeout(retry);
  },
  { once: true },
);
void project().catch(projectionUnavailable);
