export type PeerMode = "cast" | "upload" | "download";
export type PeerSignal =
  | { kind: "ready" | "left" | "offline" }
  | { kind: "offer" | "restart" | "answer"; sdp: string };

export type TransferFile = {
  id: string;
  name: string;
  type: string;
  size: number;
};
export type TransferSource = {
  file: TransferFile;
  read(offset: number, length: number): Promise<ArrayBuffer>;
};
export type TransferWriter = {
  append(bytes: ArrayBuffer): Promise<void>;
  finish(): Promise<void>;
  abort(): void;
};

export type TransferHandlers = {
  manifest?(files: TransferFile[]): void;
  decision?(accepted: boolean): void;
  download?(id: string): void;
  receive?(file: TransferFile): Promise<TransferWriter>;
  error?(error: unknown): void;
};

export type FileHostOptions = {
  origin: string;
  outgoing?: TransferSource[];
  signal: AbortSignal;
  offer: (
    event: import("../fcboard/fileTransferStorage").TransferEvent & {
      kind: "offer";
    },
    answer: (accept: boolean) => void,
  ) => void;
  event: (
    event: import("../fcboard/fileTransferStorage").TransferEvent,
  ) => void;
  writer: (
    file: TransferFile,
    done: (file: import("../fcboard/fileTransferStorage").ReceivedFile) => void,
  ) => Promise<TransferWriter>;
  fail: (offline: boolean) => void;
};
