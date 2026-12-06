import { registerPlugin } from "@capacitor/core";

export type LocalNetwork = {
  address: string;
  name: string;
  transport: "wifi" | "ethernet" | "";
};

export const projectionNetwork = registerPlugin<{
  network(options: { address?: string }): Promise<LocalNetwork>;
}>("FcboardProjection");
