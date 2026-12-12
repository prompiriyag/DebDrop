import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "../src/styles/global.css";
import RoomView, { type RoomSession } from "../src/components/RoomView";
import type { Member, Offer, RoomData } from "../src/lib/room";
import type { PeerInfo, TransferInfo } from "../src/lib/rtc/peerManager";

/** Renders the room screen with fixed sample data so the design can be checked without a backend. */
const now = Date.now();
const room: RoomData = {
  id: "3f6c1b0e-6d1c-4a52-9c7b-2d3a4f5e6a7b",
  hostUid: "me",
  createdAtMs: now - 3 * 60_000,
  extraMinutes: 0,
  locked: false,
  banned: [],
};
const members: Member[] = [
  { slot: "m0", uid: "me", name: "Amber Otter", joinedAt: now - 180_000 },
  { slot: "m1", uid: "u2", name: "Quiet Heron", joinedAt: now - 120_000 },
  { slot: "m2", uid: "u3", name: "Swift Willow", joinedAt: now - 60_000 },
  { slot: "m3", uid: "u4", name: "Olive Comet", joinedAt: now - 30_000 },
];
const offers: Offer[] = [
  { id: "o1", ownerUid: "u2", name: "Quarterly report final v3.pdf", size: 4_812_330, type: "application/pdf", createdAtMs: now },
  { id: "o2", ownerUid: "u3", name: "setup-installer.exe", size: 82_410_112, type: "", createdAtMs: now },
  { id: "o3", ownerUid: "me", name: "site-photos.zip", size: 213_004_881, type: "application/zip", createdAtMs: now },
  { id: "o4", ownerUid: "u4", name: "meeting-notes.txt", size: 2_048, type: "text/plain", createdAtMs: now },
];
const peers: Record<string, PeerInfo> = {
  u2: { uid: "u2", status: "connected", kind: "local" },
  u3: { uid: "u3", status: "connected", kind: "stun" },
  u4: { uid: "u4", status: "failed", kind: "unknown" },
};
const transfers: TransferInfo[] = [
  { id: "t1", direction: "download", peerUid: "u2", offerId: "o1", name: "Quarterly report final v3.pdf", size: 4_812_330, transferred: 2_100_000, status: "active", startedAt: now - 2000 },
  { id: "t2", direction: "upload", peerUid: "u3", offerId: "o3", name: "site-photos.zip", size: 213_004_881, transferred: 150_000_000, status: "active", startedAt: now - 9000 },
  { id: "t3", direction: "download", peerUid: "u4", offerId: "o4", name: "meeting-notes.txt", size: 2_048, transferred: 2_048, status: "done", startedAt: now - 20000 },
  { id: "t4", direction: "download", peerUid: "u3", offerId: "o2", name: "setup-installer.exe", size: 82_410_112, transferred: 0, status: "error", error: "Connection lost", startedAt: now - 40000 },
];

const noop = () => undefined;
const session = {
  status: "ready",
  error: null,
  notice: new URLSearchParams(location.search).has("notice") ? "This browser cannot save files larger than 1 GB. Use Chrome or Edge on a computer." : null,
  dismissNotice: noop,
  uid: "me",
  room,
  members,
  offers,
  peers,
  transfers,
  localOfferIds: new Set(["o3"]),
  savable: new Set(["t3"]),
  isHost: true,
  addFiles: async () => undefined,
  unshare: async () => undefined,
  download: async () => undefined,
  saveFile: noop,
  cancelTransfer: noop,
  retryPeer: noop,
  leave: async () => undefined,
  hostActions: { setLocked: noop, extend: noop, remove: noop },
} as unknown as RoomSession;

createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <RoomView session={session} room={room} uid="me" onLeave={noop} />
  </MemoryRouter>
);
