import { cloudShareAddress } from "./cloudShare";

/** A deployment can use another trusted HTTPS signaling origin on its LAN. */
export const peerEndpoint = () =>
  cloudShareAddress(
    import.meta.env.VITE_PEER_SIGNAL_ORIGIN || "https://101.96.199.53/",
  );
