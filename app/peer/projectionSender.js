import { gatherPeerIce, joinPeer } from "./peerSignaling.js";

export function startProjectionPage(room, strings) {
  const status = document.getElementById("status");
  const start = document.getElementById("action");
  const stop = document.getElementById("stop");
  start.textContent = strings.choose;
  stop.textContent = strings.stop;
  start.hidden = false;
  status.textContent = strings.ready;

  if (
    !navigator.mediaDevices?.getDisplayMedia ||
    typeof RTCPeerConnection === "undefined"
  ) {
    status.textContent = strings.unsupported;
    start.disabled = true;
    return;
  }
  let socket;
  let active;
  let ready = false;
  const connect = () => {
    start.disabled = true;
    ready = false;
    const current = joinPeer(room, async (signal) => {
      if (socket !== current) {
        return;
      }
      if (signal.kind === "offline") {
        ready = false;
        if (active) {
          end(
            active.peer?.connectionState === "connected"
              ? strings.ended
              : strings.failed,
          );
        } else {
          status.textContent = strings.failed;
          start.disabled = false;
        }
      } else if (signal.kind === "answer" && active?.peer) {
        try {
          await active.peer.setRemoteDescription({
            type: "answer",
            sdp: signal.sdp,
          });
        } catch {
          end(strings.failed);
        }
      }
    });
    socket = current;
    void current.ready.then(
      () => {
        if (socket === current) {
          ready = true;
        }
        if (socket === current && !active) {
          status.textContent = strings.ready;
          start.disabled = false;
        }
      },
      () => {
        if (socket === current && !active) {
          status.textContent = strings.failed;
          start.disabled = false;
        }
      },
    );
    return current;
  };
  function end(message) {
    const session = active;
    active = undefined;
    if (session) {
      const current = socket;
      socket = undefined;
      current?.close();
      clearTimeout(session.timeout);
      clearTimeout(session.retry);
      session.peer?.close();
      session.stream?.getTracks().forEach((track) => track.stop());
    }
    status.textContent = message;
    start.disabled = false;
    stop.hidden = true;
  }

  start.addEventListener("click", async () => {
    if (active) {
      return;
    }
    const current = ready && socket?.active ? socket : connect();
    const session = {};
    active = session;
    start.disabled = true;
    status.textContent = strings.connecting;
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { resizeMode: "none", frameRate: { ideal: 60 } },
        audio: true,
      });
      if (active !== session) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      session.stream = stream;
      stop.hidden = false;
      stream.getVideoTracks()[0].addEventListener("ended", () => {
        if (active === session) {
          end(strings.ended);
        }
      });
      const peer = new RTCPeerConnection({ iceServers: [] });
      session.peer = peer;
      for (const track of stream.getTracks()) {
        const sender = peer.addTrack(track, stream);
        if (track.kind !== "video") {
          continue;
        }
        if ("contentHint" in track) {
          track.contentHint = "detail";
        }
        const transceiver = peer
          .getTransceivers()
          .find((entry) => entry.sender === sender);
        if (transceiver?.setCodecPreferences) {
          const codecs = RTCRtpReceiver.getCapabilities?.("video")?.codecs;
          const isVp8 = ({ mimeType }) =>
            mimeType.toLowerCase() === "video/vp8";
          if (codecs?.some(isVp8)) {
            try {
              transceiver.setCodecPreferences([
                ...codecs.filter(isVp8),
                ...codecs.filter((codec) => !isVp8(codec)),
              ]);
            } catch {
              // Keep the browser's codec order when preferences are rejected.
            }
          }
        }
        const parameters = sender.getParameters();
        parameters.degradationPreference = "maintain-resolution";
        await sender.setParameters(parameters).catch(() => {});
      }
      session.timeout = setTimeout(() => {
        if (active === session) {
          end(strings.failed);
        }
      }, 20000);
      const sendOffer = async (restart) => {
        const offer = await peer.createOffer({ iceRestart: restart });
        await peer.setLocalDescription(offer);
        await gatherPeerIce(peer);
        if (active === session) {
          current.send({
            kind: restart ? "restart" : "offer",
            sdp: peer.localDescription.sdp,
          });
        }
      };
      peer.addEventListener("connectionstatechange", () => {
        if (active !== session) {
          return;
        }
        if (peer.connectionState === "connected") {
          clearTimeout(session.timeout);
          clearTimeout(session.retry);
          session.retry = undefined;
          status.textContent = strings.sharing;
        } else if (
          ["disconnected", "failed"].includes(peer.connectionState) &&
          !session.retry
        ) {
          status.textContent = strings.connecting;
          clearTimeout(session.timeout);
          session.timeout = setTimeout(() => {
            if (active === session) {
              end(strings.failed);
            }
          }, 20000);
          session.retry = setTimeout(
            () => {
              if (
                active !== session ||
                !current.active ||
                peer.signalingState !== "stable"
              ) {
                return;
              }
              void sendOffer(true).catch(() => {
                if (active === session) {
                  end(strings.failed);
                }
              });
            },
            peer.connectionState === "failed" ? 0 : 2500,
          );
        }
      });
      await current.ready;
      await sendOffer(false);
    } catch (error) {
      if (active === session) {
        end(error?.name === "NotAllowedError" ? strings.ended : strings.failed);
      }
    }
  });
  stop.addEventListener("click", () => end(strings.ended));
  window.addEventListener(
    "pagehide",
    () => {
      end(strings.ended);
      socket?.close();
    },
    { once: true },
  );
  connect();
}
