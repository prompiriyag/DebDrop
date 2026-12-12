export type SignalKind = "offer" | "answer" | "retry";

export interface SignalMessage {
  from: string;
  to: string;
  kind: SignalKind;
  session: string;
  sdp: string;
  /** Sender's clock, used only to discard stale messages. */
  ts: number;
}

/** Transport for the one-off handshake messages. Implemented on top of Firestore. */
export interface Signaling {
  send(message: Omit<SignalMessage, "from" | "ts">): Promise<void>;
  subscribe(handler: (message: SignalMessage) => void): () => void;
}
