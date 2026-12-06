import { hostFileTransfer } from "./fileTransferHost.js";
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

async function project() {
  const video = document.querySelector("video");
  const restart = () => {
    if (!controller.signal.aborted) {
      setTimeout(() => {
        if (!controller.signal.aborted) {
          void project().catch(restart);
        }
      }, 4000);
    }
  };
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
        disconnected(message.kind === "left" ? "waiting" : "error");
        if (message.kind === "offline") {
          restart();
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

async function files() {
  const answers = new Map();
  const url = await hostFileTransfer({
    origin: init.origin,
    outgoing:
      init.mode === "download"
        ? init.files.map((file) => ({
            file,
            async read(offset, length) {
              const { data } = invoke("read", { id: file.id, offset, length });
              return Uint8Array.from(atob(data), (character) =>
                character.charCodeAt(0),
              ).buffer;
            },
          }))
        : undefined,
    signal: controller.signal,
    offer(event, answer) {
      answers.set(event.id, answer);
      report({ ...event, id: `qr:${event.id}` });
    },
    event(event) {
      if (["cancelled", "done", "error"].includes(event.kind)) {
        answers.delete(event.id);
      }
      report({ ...event, id: `qr:${event.id}` });
    },
    async writer(file, completed) {
      const stage = invoke("begin", file);
      return {
        async append(bytes) {
          invoke("append", {
            id: stage.id,
            data: btoa(String.fromCharCode(...new Uint8Array(bytes))),
          });
        },
        async finish() {
          completed(invoke("finish", stage));
        },
        abort() {
          invoke("abort", stage);
        },
      };
    },
    fail(offline) {
      report({ kind: offline ? "offline" : "failure" });
    },
  });
  report({ kind: "ready", url });
  window.fcboardPeerCommand = (method, data) => {
    if (method === "answer") {
      const { id, accept } = JSON.parse(data);
      const key = id.slice(3);
      const answer = answers.get(key);
      answers.delete(key);
      answer?.(accept);
    }
  };
}

window.addEventListener("pagehide", () => controller.abort(), { once: true });
void (init.mode === "cast" ? project() : files()).catch(() => {
  if (!controller.signal.aborted) {
    report({ kind: "offline", state: "error" });
  }
});
