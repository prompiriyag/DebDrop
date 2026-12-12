import { signInAnonymously } from "firebase/auth";
import {
  Timestamp,
  arrayUnion,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type DocumentReference,
  type QueryDocumentSnapshot,
} from "firebase/firestore";
import { auth, db, firestoreRestBase } from "../app/firebase";
import { SLOT_IDS, acceptsNewMembers, nextExtraMinutes } from "./roomTiming";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Optional Firestore TTL field: documents carry a delete-after time so a TTL policy can prune them. */
const deleteAt = () => Timestamp.fromMillis(Date.now() + DAY_MS);

export interface RoomData {
  id: string;
  hostUid: string;
  createdAtMs: number;
  extraMinutes: number;
  locked: boolean;
  banned: string[];
}

export interface Member {
  slot: string;
  uid: string;
  name: string;
  /** Epoch ms; null while the server timestamp is still pending. */
  joinedAt: number | null;
}

export interface Offer {
  id: string;
  ownerUid: string;
  name: string;
  size: number;
  type: string;
  createdAtMs: number;
}

let signingIn: Promise<void> | null = null;

/**
 * Signs in anonymously once. Calls that overlap share one sign-in: two parallel sign-ins would create
 * two users, and Firestore could send requests as one user while the app wrote the other user's uid,
 * so every slot write was denied and the room looked full.
 */
export async function ensureAuth(): Promise<string> {
  signingIn ??= (async () => {
    await auth.authStateReady();
    if (!auth.currentUser) await signInAnonymously(auth);
  })().catch((e: unknown) => {
    signingIn = null;
    throw e;
  });
  await signingIn;
  const user = auth.currentUser;
  if (!user) throw new Error("Not signed in");
  return user.uid;
}

export function parseRoom(id: string, data: DocumentData): RoomData {
  const created = data.createdAt as Timestamp | null;
  return {
    id,
    hostUid: String(data.hostUid ?? ""),
    createdAtMs: created ? created.toMillis() : Date.now(),
    extraMinutes: Number(data.extraMinutes ?? 0),
    locked: Boolean(data.locked),
    banned: Array.isArray(data.banned) ? (data.banned as string[]) : [],
  };
}

export function parseMember(d: QueryDocumentSnapshot): Member {
  const data = d.data({ serverTimestamps: "estimate" });
  const joined = data.joinedAt as Timestamp | null;
  return {
    slot: d.id,
    uid: String(data.uid),
    name: String(data.name),
    joinedAt: d.metadata.hasPendingWrites ? null : joined ? joined.toMillis() : null,
  };
}

export function parseOffer(d: QueryDocumentSnapshot): Offer {
  const data = d.data({ serverTimestamps: "estimate" });
  const created = data.createdAt as Timestamp | null;
  return {
    id: d.id,
    ownerUid: String(data.ownerUid),
    name: String(data.name),
    size: Number(data.size),
    type: String(data.type ?? ""),
    createdAtMs: created ? created.toMillis() : Date.now(),
  };
}

/** Rules allow one new room per user every this many seconds (firestore.rules: /limits). */
export const ROOM_COOLDOWN_SECONDS = 10;

export async function createRoom(): Promise<string> {
  const uid = await ensureAuth();
  const id = crypto.randomUUID();
  // The room and the host's "last room" time go in one batch: rules refuse a room without it,
  // and refuse moving the time forward less than ROOM_COOLDOWN_SECONDS after the last room.
  const batch = writeBatch(db);
  batch.set(doc(db, "rooms", id), {
    hostUid: uid,
    createdAt: serverTimestamp(),
    deleteAt: deleteAt(),
    locked: false,
    extraMinutes: 0,
    banned: [],
  });
  batch.set(doc(db, "limits", uid), { lastRoomAt: serverTimestamp(), deleteAt: deleteAt() });
  try {
    await batch.commit();
  } catch (e) {
    if ((e as { code?: string }).code === "permission-denied" && (await createdRoomRecently(uid))) {
      throw Object.assign(new Error("Created a room moments ago"), { code: "room-cooldown" });
    }
    throw e;
  }
  return id;
}

/** Whether this user's last room was created within the cooldown, which is why a new one was refused. */
async function createdRoomRecently(uid: string): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, "limits", uid));
    const last = snap.exists() ? (snap.data().lastRoomAt as Timestamp | null) : null;
    if (!last) return false;
    // Allow a couple of seconds for this device's clock being off from the server's.
    return Date.now() - last.toMillis() < (ROOM_COOLDOWN_SECONDS + 2) * 1000;
  } catch {
    return false;
  }
}

/** Room ids are UUIDs; anything else is a mistyped link. Matches the pattern in firestore.rules. */
const ROOM_ID = /^[0-9a-f-]{36}$/;

export type JoinResult =
  | { ok: true; slot: string }
  | { ok: false; reason: "not-found" | "closed" | "banned" | "full" };

/** Join the room, reusing this device's existing slot if it was already a member. */
export async function joinRoom(roomId: string, uid: string, name: string): Promise<JoinResult> {
  if (!ROOM_ID.test(roomId)) return { ok: false, reason: "not-found" };
  const roomSnap = await getDoc(doc(db, "rooms", roomId));
  if (!roomSnap.exists()) return { ok: false, reason: "not-found" };
  const room = parseRoom(roomId, roomSnap.data());
  if (room.banned.includes(uid)) return { ok: false, reason: "banned" };

  const members = collection(db, "rooms", roomId, "members");
  const mine = await getDocs(query(members, where("uid", "==", uid)));
  const existing = mine.docs[0];
  if (existing) {
    // Refresh joinedAt so the connection roles are recalculated for this session.
    await updateDoc(existing.ref, { joinedAt: serverTimestamp(), name });
    return { ok: true, slot: existing.id };
  }

  if (!acceptsNewMembers(room, Date.now())) return { ok: false, reason: "closed" };

  for (const slot of SLOT_IDS) {
    try {
      await setDoc(doc(members, slot), { uid, name, joinedAt: serverTimestamp(), deleteAt: deleteAt() });
      return { ok: true, slot };
    } catch (e) {
      // A taken slot rejects the write; try the next one.
      if ((e as { code?: string }).code !== "permission-denied") throw e;
    }
  }
  // Every slot refused. Only call the room full if eight people are really in it.
  const fresh = await getDoc(doc(db, "rooms", roomId));
  if (fresh.exists() && !acceptsNewMembers(parseRoom(roomId, fresh.data()), Date.now())) {
    return { ok: false, reason: "closed" };
  }
  const taken = await getDocs(members);
  if (taken.size >= SLOT_IDS.length) return { ok: false, reason: "full" };
  throw Object.assign(new Error("Could not take a free slot"), { code: "join-failed" });
}

/** A batch holds at most 500 writes; stay below it. */
const BATCH_LIMIT = 450;

async function deleteAll(refs: DocumentReference[]): Promise<void> {
  for (let i = 0; i < refs.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    refs.slice(i, i + BATCH_LIMIT).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

/** Handshake messages this device sent that nobody has read yet. Rules let the sender find and delete them. */
function sentSignals(roomId: string, uid: string) {
  return getDocs(query(collection(db, "rooms", roomId, "signals"), where("from", "==", uid)));
}

/**
 * Leave the room: remove this device's slot, its shared files and its unread handshake messages.
 * Also runs on page hide (a refresh or a closed tab), so it never closes the room, even for the host.
 */
export async function leaveRoom(roomId: string, slot: string, uid: string): Promise<void> {
  const [offers, signals] = await Promise.all([
    getDocs(query(collection(db, "rooms", roomId, "offers"), where("ownerUid", "==", uid))),
    sentSignals(roomId, uid),
  ]);
  await deleteAll([...offers.docs, ...signals.docs].map((d) => d.ref).concat(doc(db, "rooms", roomId, "members", slot)));
}

/**
 * Host only, when they press Leave: close the room for everyone. Deletes every member and shared file,
 * the host's own handshake messages, and finally the room, which tells the others it has closed.
 * Messages between other members are theirs to clear: each device removes its own when it sees the room close.
 */
export async function closeRoom(roomId: string, uid: string): Promise<void> {
  const signals = collection(db, "rooms", roomId, "signals");
  const [members, offers, sent, received] = await Promise.all([
    getDocs(collection(db, "rooms", roomId, "members")),
    getDocs(collection(db, "rooms", roomId, "offers")),
    sentSignals(roomId, uid),
    getDocs(query(signals, where("to", "==", uid))),
  ]);
  const refs = [...members.docs, ...offers.docs, ...sent.docs, ...received.docs].map((d) => d.ref);
  // At most 8 members and 240 shared files, so this is one atomic batch and everyone sees the room
  // close at once. The room is last in the list, so it is only gone once everything in it is.
  await deleteAll([...refs, doc(db, "rooms", roomId)]);
}

/**
 * Called on joining. Files this device shared before a reload are listed in the room but can no
 * longer be read (the browser forgets picked files on reload), so take them down.
 */
export async function clearOwnOffers(roomId: string, uid: string): Promise<void> {
  const offers = await getDocs(query(collection(db, "rooms", roomId, "offers"), where("ownerUid", "==", uid)));
  await deleteAll(offers.docs.map((d) => d.ref));
}

/** One device should hold one slot. Remove any other slot it still holds, keeping `keep`. */
export async function dropExtraSlots(roomId: string, uid: string, keep: string, members: Member[]): Promise<void> {
  const extra = members.filter((m) => m.uid === uid && m.slot !== keep);
  await deleteAll(extra.map((m) => doc(db, "rooms", roomId, "members", m.slot)));
}

/**
 * Leave as the page closes or reloads. A normal Firestore write started then often never reaches
 * the server (iPhones cut the page off at once), and the device stays listed as a ghost member.
 * `fetch` with `keepalive` is sent even after the page is gone. Needs an ID token fetched earlier,
 * because nothing can wait for one now. Rules apply exactly as for any other request.
 */
export function leaveOnUnload(
  roomId: string,
  slot: string,
  offerIds: Iterable<string>,
  idToken: string,
  /** The App Check header, fetched earlier too: with App Check enforced, a request without it is refused. */
  extraHeaders: Record<string, string> = {}
): void {
  const paths = [`rooms/${roomId}/members/${slot}`, ...[...offerIds].map((id) => `rooms/${roomId}/offers/${id}`)];
  for (const path of paths) {
    void fetch(`${firestoreRestBase}/${path}`, {
      method: "DELETE",
      keepalive: true,
      headers: { Authorization: `Bearer ${idToken}`, ...extraHeaders },
    }).catch(() => undefined);
  }
}

/** After the room has closed: clear this device's unread handshake messages. */
export async function clearSentSignals(roomId: string, uid: string): Promise<void> {
  const sent = await sentSignals(roomId, uid);
  await deleteAll(sent.docs.map((d) => d.ref));
}

/** Files one member can share at a time. Rules enforce it through the offer ids below. */
export const MAX_OFFERS_PER_MEMBER = 30;

/**
 * The first free offer id for a slot, "m3-0" to "m3-29", or null when all are taken.
 * `taken` is every offer id in the room, including any left behind by someone who held the slot before.
 */
export function freeOfferId(slot: string, taken: ReadonlySet<string>): string | null {
  for (let n = 0; n < MAX_OFFERS_PER_MEMBER; n++) {
    const id = `${slot}-${n}`;
    if (!taken.has(id)) return id;
  }
  return null;
}

export async function addOffer(
  roomId: string,
  offerId: string,
  slot: string,
  uid: string,
  file: { name: string; size: number; type: string }
): Promise<string> {
  const ref = doc(db, "rooms", roomId, "offers", offerId);
  await setDoc(ref, {
    ownerUid: uid,
    slot,
    name: file.name.slice(0, 255),
    size: file.size,
    type: file.type.slice(0, 127),
    createdAt: serverTimestamp(),
    deleteAt: deleteAt(),
  });
  return ref.id;
}

export async function removeOffer(roomId: string, offerId: string): Promise<void> {
  await deleteDoc(doc(db, "rooms", roomId, "offers", offerId));
}

export async function setLocked(roomId: string, locked: boolean): Promise<void> {
  await updateDoc(doc(db, "rooms", roomId), { locked });
}

export async function extendRoom(roomId: string, currentExtra: number): Promise<void> {
  await updateDoc(doc(db, "rooms", roomId), { extraMinutes: nextExtraMinutes(currentExtra) });
}

/** Host only: ban a member and take down the files they shared, which nobody could download anyway. */
export async function removeMember(roomId: string, member: Member): Promise<void> {
  const offers = await getDocs(query(collection(db, "rooms", roomId, "offers"), where("ownerUid", "==", member.uid)));
  const batch = writeBatch(db);
  batch.update(doc(db, "rooms", roomId), { banned: arrayUnion(member.uid) });
  batch.delete(doc(db, "rooms", roomId, "members", member.slot));
  offers.forEach((o) => batch.delete(o.ref));
  await batch.commit();
}
