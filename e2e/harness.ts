import { PeerManager, type PeerInfo, type TransferInfo } from "../src/lib/rtc/peerManager";
import type { SignalMessage, Signaling } from "../src/lib/rtc/signaling";
import type { FileSink } from "../src/lib/rtc/transfer";

/** Handshake transport for tests: tabs of one browser talk over a BroadcastChannel instead of Firestore. */
function broadcastSignaling(room: string, self: string): Signaling {
  const channel = new BroadcastChannel(`debdrop-test-${room}`);
  const handlers = new Set<(m: SignalMessage) => void>();
  channel.onmessage = (ev) => {
    const m = ev.data as SignalMessage;
    if (m.to === self) handlers.forEach((h) => h(m));
  };
  return {
    async send(message) {
      channel.postMessage({ ...message, from: self, ts: Date.now() });
    },
    subscribe(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
  };
}

function patternBytes(size: number, seed: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < size; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out[i] = x & 0xff;
  }
  return out;
}

async function sha256(data: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

const peers: Record<string, PeerInfo> = {};
/** Every status change, in order, so tests can see whether a connection restarted. */
const peerEvents: PeerInfo[] = [];
const transfers = new Map<string, TransferInfo>();
const files = new Map<string, File>();
let manager: PeerManager | null = null;

const harness = {
  start(room: string, self: string) {
    manager = new PeerManager({
      selfUid: self,
      signaling: broadcastSignaling(room, self),
      // No STUN: both tabs are on the same machine, so host candidates are enough and tests stay offline.
      iceServers: [],
      getLocalFile: (id) => files.get(id),
      onPeer: (info) => {
        peers[info.uid] = info;
        peerEvents.push(info);
      },
      onTransfer: (info) => {
        transfers.set(info.id, info);
      },
    });
  },

  syncMembers(members: Array<{ uid: string; joinedAt: number }>, selfJoinedAt: number) {
    manager?.syncMembers(members, selfJoinedAt);
  },

  async addFile(offerId: string, name: string, size: number, seed: number) {
    const bytes = patternBytes(size, seed);
    files.set(offerId, new File([bytes], name));
    return sha256(bytes);
  },

  peer(uid: string): PeerInfo | undefined {
    return peers[uid];
  },

  /** How many times the connection to `uid` has gone back to "connecting". */
  restarts(uid: string): number {
    return peerEvents.filter((e) => e.uid === uid && e.status === "connecting").length;
  },

  /** Mark a live connection as failed, the way a dropped network would, to exercise reconnection. */
  failPeer(uid: string) {
    const internals = manager as unknown as {
      peers: Map<string, { status: string }>;
      setStatus: (entry: unknown, status: string) => void;
    };
    const entry = internals.peers.get(uid);
    if (entry) internals.setStatus.call(manager, entry, "failed");
  },

  transfersList(): TransferInfo[] {
    return [...transfers.values()];
  },

  /** Download and resolve with the hash of what arrived (kept in memory, nothing is saved to disk). */
  download(peerUid: string, offerId: string, name: string, size: number): Promise<{ sha256: string; size: number; id: string }> {
    return new Promise((resolve, reject) => {
      const chunks: ArrayBuffer[] = [];
      const sink: FileSink = {
        async write(chunk) {
          chunks.push(chunk);
        },
        async close() {
          const total = chunks.reduce((n, c) => n + c.byteLength, 0);
          const all = new Uint8Array(total);
          let offset = 0;
          for (const c of chunks) {
            all.set(new Uint8Array(c), offset);
            offset += c.byteLength;
          }
          resolve({ sha256: await sha256(all), size: total, id });
        },
        async abort() {
          chunks.length = 0;
        },
      };
      let id = "";
      try {
        id = manager!.download(peerUid, { id: offerId, name, size }, () => sink);
      } catch (e) {
        return reject(e);
      }
      const watch = setInterval(() => {
        const t = transfers.get(id);
        if (t && (t.status === "error" || t.status === "cancelled")) {
          clearInterval(watch);
          reject(new Error(`${t.status}: ${t.error ?? ""}`));
        } else if (t?.status === "done") {
          clearInterval(watch);
        }
      }, 50);
    });
  },

  /** Start a download without waiting; returns the transfer id so a test can cancel it. */
  startDownload(peerUid: string, offerId: string, name: string, size: number): string {
    const sink: FileSink = { write: async () => undefined, close: async () => undefined, abort: async () => undefined };
    return manager!.download(peerUid, { id: offerId, name, size }, () => sink);
  },

  cancel(id: string) {
    manager?.cancel(id);
  },

  transfer(id: string): TransferInfo | undefined {
    return transfers.get(id);
  },
};

declare global {
  interface Window {
    harness: typeof harness;
  }
}
window.harness = harness;
