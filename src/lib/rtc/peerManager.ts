import { parseCtl, parseXferLabel, xferLabel, type CtlMessage } from "./protocol";
import type { SignalMessage, Signaling } from "./signaling";
import {
  receiveFile,
  sendFile,
  TransferCancelled,
  TransferError,
  type ChannelLike,
  type FileSink,
  type ReceiveMeta,
} from "./transfer";
import { randomId } from "../random";
import { sanitizeFilename } from "../filename";

export const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.l.google.com:19302" },
];

const ICE_GATHER_TIMEOUT_MS = 4000;
const CONNECT_TIMEOUT_MS = 20_000;
/** A "disconnected" connection often recovers by itself; give it this long before reconnecting. */
const DISCONNECT_GRACE_MS = 6000;
/** Automatic reconnection attempts after a connection fails, and the wait before each. */
const AUTO_RETRY_DELAYS_MS = [1500, 4000, 10_000];
const REQUEST_TIMEOUT_MS = 15_000;
const STALE_SIGNAL_MS = 5 * 60_000;
/** Uploads one device may pull from us at the same time. Stops a peer from asking for the same file over and over. */
const MAX_UPLOADS_PER_PEER = 3;

export type PeerStatus = "connecting" | "connected" | "failed" | "closed";
/** local: same network, stun: direct across networks, relay: through a TURN server. */
export type ConnectionKind = "local" | "stun" | "relay" | "unknown";

export interface PeerInfo {
  uid: string;
  status: PeerStatus;
  kind: ConnectionKind;
}

export type TransferStatus = "requesting" | "active" | "done" | "error" | "cancelled";

export interface TransferInfo {
  id: string;
  direction: "upload" | "download";
  peerUid: string;
  offerId: string;
  name: string;
  size: number;
  transferred: number;
  status: TransferStatus;
  error?: string;
  startedAt: number;
}

export interface MemberRef {
  uid: string;
  /** Epoch ms, or null while the server timestamp is still pending. */
  joinedAt: number | null;
}

export interface PeerManagerOptions {
  selfUid: string;
  signaling: Signaling;
  iceServers?: RTCIceServer[];
  getLocalFile: (offerId: string) => File | undefined;
  onPeer: (info: PeerInfo) => void;
  onTransfer: (info: TransferInfo) => void;
}

interface PeerEntry {
  uid: string;
  session: string;
  pc: RTCPeerConnection;
  ctl: RTCDataChannel | null;
  status: PeerStatus;
  kind: ConnectionKind;
  timer: ReturnType<typeof setTimeout> | null;
}

interface ActiveTransfer {
  info: TransferInfo;
  abort: AbortController;
  /** Set for downloads until the sender opens the data channel. */
  makeSink?: (meta: ReceiveMeta) => FileSink | Promise<FileSink>;
  /** Size listed in the room. The sender's header must match it. */
  expectedSize?: number;
  requestTimer?: ReturnType<typeof setTimeout>;
}

export class PeerManager {
  private peers = new Map<string, PeerEntry>();
  private members = new Map<string, number | null>();
  private selfJoinedAt = Number.POSITIVE_INFINITY;
  private transfers = new Map<string, ActiveTransfer>();
  /** Offers from people the member list has not shown yet. Handled once they appear, dropped otherwise. */
  private pendingOffers = new Map<string, SignalMessage>();
  /** Automatic reconnection attempts made since each peer was last connected. */
  private autoRetries = new Map<string, number>();
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private unsubscribe: () => void;
  private closed = false;

  constructor(private opts: PeerManagerOptions) {
    this.unsubscribe = opts.signaling.subscribe((m) => void this.onSignal(m));
  }

  /** Reconcile connections with the current member list. */
  syncMembers(list: MemberRef[], selfJoinedAt: number): void {
    if (this.closed) return;
    this.selfJoinedAt = selfJoinedAt;
    // One device may briefly hold two slots. Treat it as one member with its latest join time,
    // otherwise the two times would look like a rejoin on every update and restart the connection.
    const latest = new Map<string, number | null>();
    for (const m of list) {
      const prev = latest.get(m.uid);
      if (prev === undefined || (m.joinedAt !== null && (prev === null || m.joinedAt > prev))) latest.set(m.uid, m.joinedAt);
    }
    const members: MemberRef[] = [...latest].map(([uid, joinedAt]) => ({ uid, joinedAt }));
    const seen = new Set<string>();
    for (const m of members) {
      if (m.uid === this.opts.selfUid) continue;
      seen.add(m.uid);
      const known = this.members.has(m.uid);
      const changed = known && this.members.get(m.uid) !== m.joinedAt;
      this.members.set(m.uid, m.joinedAt);
      const pending = this.pendingOffers.get(m.uid);
      if (pending) {
        this.pendingOffers.delete(m.uid);
        void this.onSignal(pending);
      } else if ((!known || changed) && this.isOfferer(m, selfJoinedAt)) {
        void this.startOffer(m.uid);
      }
    }
    for (const uid of [...this.members.keys()]) {
      if (!seen.has(uid)) {
        this.members.delete(uid);
        this.cancelAutoRetry(uid);
        this.autoRetries.delete(uid);
        this.dropPeer(uid, "closed");
      }
    }
    for (const uid of [...this.pendingOffers.keys()]) {
      if (!seen.has(uid)) this.pendingOffers.delete(uid);
    }
  }

  /** The member who joined later starts the handshake, so both sides agree without negotiation. */
  private isOfferer(peer: MemberRef, selfJoinedAt: number): boolean {
    const theirs = peer.joinedAt ?? Number.POSITIVE_INFINITY;
    if (selfJoinedAt !== theirs) return selfJoinedAt > theirs;
    return this.opts.selfUid > peer.uid;
  }

  getPeer(uid: string): PeerInfo | undefined {
    const p = this.peers.get(uid);
    return p ? { uid, status: p.status, kind: p.kind } : undefined;
  }

  /** The Retry button: start over, with a fresh set of automatic attempts after this one. */
  retry(uid: string): void {
    this.autoRetries.delete(uid);
    this.reconnect(uid);
  }

  /**
   * The page is back in view or the network returned: reconnect anyone who is not connected now.
   * Connections that are fine are left alone.
   */
  nudge(): void {
    if (this.closed) return;
    for (const uid of this.members.keys()) {
      const entry = this.peers.get(uid);
      if (!entry || entry.status === "failed" || entry.status === "closed" || entry.pc.connectionState === "disconnected") {
        this.autoRetries.delete(uid);
        this.cancelAutoRetry(uid);
        this.reconnect(uid);
      }
    }
  }

  /** Re-run the handshake: the offerer restarts, the other side asks it to. */
  private reconnect(uid: string): void {
    const joinedAt = this.members.get(uid);
    if (this.closed || joinedAt === undefined) return;
    if (this.isOfferer({ uid, joinedAt }, this.selfJoinedAt)) {
      void this.startOffer(uid);
    } else {
      this.dropPeer(uid, "closed", false);
      this.createEntry(uid, randomId());
      void this.opts.signaling.send({ to: uid, kind: "retry", session: randomId(), sdp: "" });
    }
  }

  // --- handshake -----------------------------------------------------------

  private createEntry(uid: string, session: string): PeerEntry {
    this.dropPeer(uid, "closed", false);
    const pc = new RTCPeerConnection({ iceServers: this.opts.iceServers ?? ICE_SERVERS });
    const entry: PeerEntry = { uid, session, pc, ctl: null, status: "connecting", kind: "unknown", timer: null };
    this.peers.set(uid, entry);

    pc.onconnectionstatechange = () => {
      if (this.peers.get(uid) !== entry) return;
      if (pc.connectionState === "connected") {
        this.clearTimer(entry);
        this.autoRetries.delete(uid);
        this.cancelAutoRetry(uid);
        this.setStatus(entry, "connected");
        void this.detectKind(entry);
      } else if (pc.connectionState === "disconnected") {
        // Often a blip (a phone switching networks or waking up). Reconnect only if it does not come back.
        this.clearTimer(entry);
        entry.timer = setTimeout(() => {
          if (this.peers.get(uid) === entry && pc.connectionState !== "connected") this.setStatus(entry, "failed");
        }, DISCONNECT_GRACE_MS);
      } else if (pc.connectionState === "failed") {
        this.setStatus(entry, "failed");
      } else if (pc.connectionState === "closed") {
        this.setStatus(entry, "closed");
      }
    };
    pc.ondatachannel = (ev) => {
      if (this.peers.get(uid) !== entry) return;
      if (ev.channel.label === "ctl") this.attachCtl(entry, ev.channel);
      else this.onIncomingChannel(entry, ev.channel);
    };
    entry.timer = setTimeout(() => {
      if (this.peers.get(uid) === entry && entry.status === "connecting") this.setStatus(entry, "failed");
    }, CONNECT_TIMEOUT_MS);
    this.opts.onPeer({ uid, status: "connecting", kind: "unknown" });
    return entry;
  }

  private async startOffer(uid: string): Promise<void> {
    if (this.closed) return;
    const entry = this.createEntry(uid, randomId());
    try {
      this.attachCtl(entry, entry.pc.createDataChannel("ctl"));
      await entry.pc.setLocalDescription(await entry.pc.createOffer());
      await iceComplete(entry.pc);
      if (this.peers.get(uid) !== entry) return;
      await this.opts.signaling.send({
        to: uid,
        kind: "offer",
        session: entry.session,
        sdp: entry.pc.localDescription?.sdp ?? "",
      });
    } catch {
      if (this.peers.get(uid) === entry) this.setStatus(entry, "failed");
    }
  }

  private async onSignal(m: SignalMessage): Promise<void> {
    if (this.closed || Date.now() - m.ts > STALE_SIGNAL_MS) return;
    // Only people currently in the room may connect. A removed member's last messages are ignored.
    if (!this.members.has(m.from)) {
      if (m.kind === "offer") this.pendingOffers.set(m.from, m);
      return;
    }
    try {
      if (m.kind === "offer") await this.acceptOffer(m);
      else if (m.kind === "answer") await this.acceptAnswer(m);
      else if (m.kind === "retry") await this.startOffer(m.from);
    } catch {
      const entry = this.peers.get(m.from);
      if (entry) this.setStatus(entry, "failed");
    }
  }

  private async acceptOffer(m: SignalMessage): Promise<void> {
    const entry = this.createEntry(m.from, m.session);
    await entry.pc.setRemoteDescription({ type: "offer", sdp: m.sdp });
    await entry.pc.setLocalDescription(await entry.pc.createAnswer());
    await iceComplete(entry.pc);
    if (this.peers.get(m.from) !== entry) return;
    await this.opts.signaling.send({
      to: m.from,
      kind: "answer",
      session: m.session,
      sdp: entry.pc.localDescription?.sdp ?? "",
    });
  }

  private async acceptAnswer(m: SignalMessage): Promise<void> {
    const entry = this.peers.get(m.from);
    if (!entry || entry.session !== m.session || entry.pc.signalingState !== "have-local-offer") return;
    await entry.pc.setRemoteDescription({ type: "answer", sdp: m.sdp });
  }

  private clearTimer(entry: PeerEntry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
  }

  private setStatus(entry: PeerEntry, status: PeerStatus): void {
    if (entry.status === status) return;
    entry.status = status;
    if (status !== "connected") entry.kind = status === "connecting" ? entry.kind : "unknown";
    this.opts.onPeer({ uid: entry.uid, status, kind: entry.kind });
    if (status === "failed") this.scheduleAutoRetry(entry.uid);
  }

  /**
   * After a failure, try again a few times on our own before leaving it to the Retry button.
   * The side that answers waits twice as long, so the offerer usually restarts first and
   * the two do not both start a handshake at once.
   */
  private scheduleAutoRetry(uid: string): void {
    if (this.closed || !this.members.has(uid) || this.retryTimers.has(uid)) return;
    const attempt = this.autoRetries.get(uid) ?? 0;
    const delay = AUTO_RETRY_DELAYS_MS[attempt];
    if (delay === undefined) return;
    const joinedAt = this.members.get(uid) ?? null;
    const wait = this.isOfferer({ uid, joinedAt }, this.selfJoinedAt) ? delay : delay * 2;
    this.retryTimers.set(
      uid,
      setTimeout(() => {
        this.retryTimers.delete(uid);
        const entry = this.peers.get(uid);
        // The other side may already have started again.
        if (entry && (entry.status === "connected" || entry.status === "connecting")) return;
        this.autoRetries.set(uid, attempt + 1);
        this.reconnect(uid);
      }, wait)
    );
  }

  private cancelAutoRetry(uid: string): void {
    const timer = this.retryTimers.get(uid);
    if (timer) clearTimeout(timer);
    this.retryTimers.delete(uid);
  }

  private async detectKind(entry: PeerEntry): Promise<void> {
    try {
      const stats = await entry.pc.getStats();
      let pairId: string | undefined;
      stats.forEach((r) => {
        if (r.type === "transport" && typeof r.selectedCandidatePairId === "string") pairId = r.selectedCandidatePairId;
      });
      let pair: RTCIceCandidatePairStats | undefined;
      stats.forEach((r) => {
        if (r.type !== "candidate-pair") return;
        if ((pairId && r.id === pairId) || (!pairId && r.nominated && r.state === "succeeded")) pair = r;
      });
      if (!pair) return;
      const local = stats.get(pair.localCandidateId) as { candidateType?: string } | undefined;
      const remote = stats.get(pair.remoteCandidateId) as { candidateType?: string } | undefined;
      const types = [local?.candidateType, remote?.candidateType];
      entry.kind = types.includes("relay") ? "relay" : types.every((t) => t === "host") ? "local" : "stun";
      if (this.peers.get(entry.uid) === entry) this.opts.onPeer({ uid: entry.uid, status: entry.status, kind: entry.kind });
    } catch {
      /* statistics are informational only */
    }
  }

  private dropPeer(uid: string, status: PeerStatus, notify = true): void {
    const entry = this.peers.get(uid);
    if (!entry) return;
    this.peers.delete(uid);
    this.clearTimer(entry);
    entry.pc.onconnectionstatechange = null;
    entry.pc.ondatachannel = null;
    try {
      entry.pc.close();
    } catch {
      /* already closed */
    }
    for (const t of this.transfers.values()) {
      if (t.info.peerUid === uid && (t.info.status === "active" || t.info.status === "requesting")) {
        this.finish(t, "error", "Connection lost");
      }
    }
    if (notify) this.opts.onPeer({ uid, status, kind: "unknown" });
  }

  // --- control channel & transfers ----------------------------------------

  private attachCtl(entry: PeerEntry, channel: RTCDataChannel): void {
    entry.ctl = channel;
    channel.onmessage = (ev) => {
      const msg = parseCtl(ev.data);
      if (msg) this.onCtl(entry, msg);
    };
  }

  private sendCtl(entry: PeerEntry, msg: CtlMessage): void {
    if (entry.ctl?.readyState === "open") entry.ctl.send(JSON.stringify(msg));
  }

  private onCtl(entry: PeerEntry, msg: CtlMessage): void {
    if (msg.t === "request") {
      const file = this.opts.getLocalFile(msg.offerId);
      if (!file) return this.sendCtl(entry, { t: "reject", id: msg.id, reason: "File is no longer available" });
      const running = [...this.transfers.values()].filter(
        (t) => t.info.direction === "upload" && t.info.peerUid === entry.uid && t.info.status === "active"
      ).length;
      if (running >= MAX_UPLOADS_PER_PEER) {
        return this.sendCtl(entry, {
          t: "reject",
          id: msg.id,
          reason: `Up to ${MAX_UPLOADS_PER_PEER} downloads from one device at a time. Try again when one finishes.`,
        });
      }
      // Probe the file first: a file that was moved, edited or is still syncing fails to read
      // after the page picked it, and the receiver should hear why instead of "Connection lost".
      void file
        .slice(0, 1)
        .arrayBuffer()
        .then(
          () => this.startUpload(entry, msg.id, msg.offerId, file),
          () =>
            this.sendCtl(entry, {
              t: "reject",
              id: msg.id,
              reason: "The sender can no longer read this file. It may have been moved, changed or still syncing.",
            })
        );
    } else if (msg.t === "reject") {
      const t = this.transfers.get(msg.id);
      if (t && t.info.peerUid === entry.uid) this.finish(t, "error", msg.reason);
    } else if (msg.t === "cancel") {
      const t = this.transfers.get(msg.id);
      if (t && t.info.peerUid === entry.uid) {
        t.abort.abort();
        this.finish(t, "cancelled");
      }
    }
  }

  private emit(t: ActiveTransfer): void {
    this.opts.onTransfer({ ...t.info });
  }

  private finish(t: ActiveTransfer, status: TransferStatus, error?: string): void {
    if (t.info.status === "done" || t.info.status === "error" || t.info.status === "cancelled") return;
    if (t.requestTimer) clearTimeout(t.requestTimer);
    t.info.status = status;
    if (error) t.info.error = error;
    this.emit(t);
  }

  private startUpload(entry: PeerEntry, id: string, offerId: string, file: File): void {
    const transfer: ActiveTransfer = {
      info: {
        id,
        direction: "upload",
        peerUid: entry.uid,
        offerId,
        name: file.name,
        size: file.size,
        transferred: 0,
        status: "active",
        startedAt: Date.now(),
      },
      abort: new AbortController(),
    };
    this.transfers.set(id, transfer);
    this.emit(transfer);

    const channel = entry.pc.createDataChannel(xferLabel(id));
    channel.onopen = () => {
      sendFile(channel as unknown as ChannelLike, file, file.name, {
        signal: transfer.abort.signal,
        onProgress: (sent) => {
          transfer.info.transferred = sent;
          this.emit(transfer);
        },
      })
        .then(() => this.finish(transfer, "done"))
        .catch((e: unknown) =>
          e instanceof TransferCancelled
            ? this.finish(transfer, "cancelled")
            : this.finish(transfer, "error", e instanceof Error ? e.message : "Transfer failed")
        );
    };
  }

  private onIncomingChannel(entry: PeerEntry, channel: RTCDataChannel): void {
    const id = parseXferLabel(channel.label);
    const transfer = id ? this.transfers.get(id) : undefined;
    if (!transfer || !transfer.makeSink || transfer.info.peerUid !== entry.uid || transfer.info.direction !== "download") {
      channel.close();
      return;
    }
    if (transfer.requestTimer) clearTimeout(transfer.requestTimer);
    transfer.info.status = "active";
    transfer.info.startedAt = Date.now();
    this.emit(transfer);

    const makeSink = transfer.makeSink;
    const expected = transfer.expectedSize;
    const checkedSink = (meta: ReceiveMeta) => {
      // A sender could list a small file and then stream a huge one; refuse anything that differs.
      if (expected !== undefined && meta.size !== expected) {
        throw new TransferError("The file sent does not match the one listed in the room");
      }
      return makeSink(meta);
    };

    receiveFile(channel as unknown as ChannelLike, checkedSink, {
      signal: transfer.abort.signal,
      onMeta: (meta) => {
        transfer.info.size = meta.size;
        transfer.info.name = sanitizeFilename(meta.name);
        this.emit(transfer);
      },
      onProgress: (received) => {
        transfer.info.transferred = received;
        this.emit(transfer);
      },
    })
      .then(() => {
        transfer.info.transferred = transfer.info.size;
        this.finish(transfer, "done");
      })
      .catch((e: unknown) =>
        e instanceof TransferCancelled
          ? this.finish(transfer, "cancelled")
          : this.finish(transfer, "error", e instanceof Error ? e.message : "Transfer failed")
      );
  }

  /** Start downloading an offered file. The sink is created by the caller (it may need a user gesture). */
  download(
    peerUid: string,
    offer: { id: string; name: string; size: number },
    makeSink: (meta: ReceiveMeta) => FileSink | Promise<FileSink>
  ): string {
    const entry = this.peers.get(peerUid);
    if (!entry || entry.status !== "connected" || entry.ctl?.readyState !== "open") {
      throw new Error("Not connected to the owner of this file");
    }
    const id = randomId();
    const transfer: ActiveTransfer = {
      info: {
        id,
        direction: "download",
        peerUid,
        offerId: offer.id,
        name: sanitizeFilename(offer.name),
        size: offer.size,
        transferred: 0,
        status: "requesting",
        startedAt: Date.now(),
      },
      abort: new AbortController(),
      makeSink,
      expectedSize: offer.size,
    };
    transfer.requestTimer = setTimeout(() => {
      transfer.abort.abort();
      this.finish(transfer, "error", "The other device did not respond");
    }, REQUEST_TIMEOUT_MS);
    this.transfers.set(id, transfer);
    this.emit(transfer);
    this.sendCtl(entry, { t: "request", id, offerId: offer.id });
    return id;
  }

  cancel(transferId: string): void {
    const t = this.transfers.get(transferId);
    if (!t) return;
    const entry = this.peers.get(t.info.peerUid);
    if (entry) this.sendCtl(entry, { t: "cancel", id: transferId });
    t.abort.abort();
    this.finish(t, "cancelled");
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    for (const uid of [...this.peers.keys()]) this.dropPeer(uid, "closed", false);
    for (const t of this.transfers.values()) t.abort.abort();
  }
}

function iceComplete(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete") finish();
    };
    const timer = setTimeout(finish, ICE_GATHER_TIMEOUT_MS);
    pc.addEventListener("icegatheringstatechange", check);
  });
}
