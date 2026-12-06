/** An installation can point both file transfer and projection at its own HTTPS ingress. */
export const peerEndpoint =
  import.meta.env.VITE_PEER_SIGNAL_ORIGIN ||
  "https://episodes-sparc-phillips-fathers.trycloudflare.com";
