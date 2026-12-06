/** @param {ArrayBuffer | Uint8Array} bytes */
const hex = (bytes) =>
  Array.from(
    bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

/** @param {URL} url @param {(message: import("./peerTypes").PeerSignal) => void} onSignal @param {AbortSignal} [signal] */
const connect = (url, onSignal, signal) => {
  signal?.throwIfAborted();
  url.protocol = "wss:";
  const socket = new WebSocket(url);
  const close = () => socket.close();
  signal?.addEventListener("abort", close, { once: true });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(close, 10000);
    socket.onmessage = ({ data }) => {
      if (typeof data !== "string") {
        close();
        return;
      }
      try {
        const message = JSON.parse(data);
        if (message.kind === "registered") {
          clearTimeout(timer);
          resolve();
        } else {
          onSignal(message);
        }
      } catch {
        close();
      }
    };
    socket.onclose = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", close);
      reject(signal?.reason || new Error("Signaling unavailable"));
      onSignal({ kind: "offline" });
    };
  });
  return {
    ready,
    close,
    /** @param {import("./peerTypes").PeerSignal} message */
    send(message) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
      }
    },
    disconnect() {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send('{"kind":"disconnect"}');
      }
    },
    get active() {
      return socket.readyState === WebSocket.OPEN;
    },
  };
};

/**
 * @param {string} origin
 * @param {import("./peerTypes").PeerMode} mode
 * @param {(message: import("./peerTypes").PeerSignal) => void} onSignal
 * @param {AbortSignal} [signal]
 */
export const hostPeer = async (origin, mode, onSignal, signal) => {
  const id = hex(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(id),
  );
  const room = hex(digest).slice(0, 32);
  const endpoint = new URL(origin);
  if (endpoint.protocol !== "https:") {
    throw new Error("Signaling requires HTTPS");
  }
  const page = new URL("/peer/index.html", endpoint);
  page.hash = `${mode}/${room}`;
  const peer = connect(
    new URL(`/peer/${room}/${id}`, endpoint),
    onSignal,
    signal,
  );
  await peer.ready;
  return { ...peer, isActive: () => peer.active, url: page.href };
};

/**
 * @param {string} room
 * @param {(message: import("./peerTypes").PeerSignal) => void} onSignal
 * @param {AbortSignal} [signal]
 */
export const joinPeer = (room, onSignal, signal) =>
  connect(new URL(`/peer/${room}`, location.origin), onSignal, signal);

/** @param {RTCPeerConnection} pc */
export const gatherPeerIce = (pc) => {
  if (pc.iceGatheringState === "complete") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete") {
        finish();
      }
    };
    const timer = setTimeout(finish, 4000);
    pc.addEventListener("icegatheringstatechange", check);
  });
};
