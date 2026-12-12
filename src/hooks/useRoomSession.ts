import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { collection, doc, orderBy, query } from "firebase/firestore";
import { appCheckHeaders, auth, db, reconnectFirestore } from "../app/firebase";
import {
  addOffer,
  clearOwnOffers,
  clearSentSignals,
  closeRoom,
  dropExtraSlots,
  ensureAuth,
  extendRoom,
  freeOfferId,
  MAX_OFFERS_PER_MEMBER,
  joinRoom,
  leaveOnUnload,
  leaveRoom,
  parseMember,
  parseOffer,
  parseRoom,
  removeMember,
  removeOffer,
  setLocked,
  type Member,
  type Offer,
  type RoomData,
} from "../lib/room";
import { PeerManager, type PeerInfo, type TransferInfo } from "../lib/rtc/peerManager";
import { createFirestoreSignaling } from "../lib/rtc/firestoreSignaling";
import { sanitizeFilename } from "../lib/filename";
import { getStoredName } from "../lib/names";
import {
  MAX_MEMORY_BYTES,
  createMemorySink,
  pickSaveTarget,
  saveBlob,
  saveReceived,
  supportsDirectSave,
  type DiskTarget,
} from "../lib/sinks";
import type { FileSink, ReceiveMeta } from "../lib/rtc/transfer";
import { ACTIVE_MINUTES, isActive } from "../lib/roomTiming";
import { watchDoc, watchQuery } from "../lib/watch";
import { isIOS } from "../lib/platform";

/** Away from the page longer than this, reopen the Firestore connection on return. */
const RECONNECT_AFTER_HIDDEN_MS = 5000;
/** ID tokens last an hour; keep a fresh one ready for leaving when the page closes. */
const TOKEN_REFRESH_MS = 10 * 60_000;

/**
 * One entry per device. A device that briefly holds two slots is shown once: this device by the
 * slot it uses, anyone else by their most recent join.
 */
function oneEntryPerDevice(list: Member[], selfUid: string, selfSlot: string | null): Member[] {
  const byUid = new Map<string, Member>();
  for (const m of list) {
    const prev = byUid.get(m.uid);
    const better =
      !prev ||
      (m.uid === selfUid ? m.slot === selfSlot : (m.joinedAt ?? Infinity) > (prev.joinedAt ?? Infinity));
    if (better) byUid.set(m.uid, m);
  }
  return [...byUid.values()];
}

/** `closed`: not accepting new people. `ended`: the host closed the room while this device was in it. */
export type SessionStatus =
  | "loading"
  | "ready"
  | "not-found"
  | "closed"
  | "banned"
  | "full"
  | "removed"
  | "ended"
  | "error";

export function useRoomSession(roomId: string) {
  const [status, setStatus] = useState<SessionStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uid, setUid] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomData | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [peers, setPeers] = useState<Record<string, PeerInfo>>({});
  const [transfers, setTransfers] = useState<TransferInfo[]>([]);
  const [localOfferIds, setLocalOfferIds] = useState<Set<string>>(new Set());
  /** Downloads kept in memory that the person can still save (browsers without direct save). */
  const [savable, setSavable] = useState<Set<string>>(new Set());
  const [selfSlot, setSelfSlot] = useState<string | null>(null);

  const managerRef = useRef<PeerManager | null>(null);
  const slotRef = useRef<string | null>(null);
  const uidRef = useRef<string | null>(null);
  const localFiles = useRef(new Map<string, File>());
  const leftRef = useRef(false);
  const hostUidRef = useRef<string | null>(null);
  const createdAtRef = useRef<number | null>(null);
  /** Every offer id in the room, so a new file takes a free one. */
  const offerIdsRef = useRef<Set<string>>(new Set());
  const bannedRef = useRef<string[]>([]);
  const tokenRef = useRef<string | null>(null);
  const appCheckRef = useRef<Record<string, string>>({});
  const keptFiles = useRef(new Map<string, { blob: Blob; name: string }>());
  /** Save locations of downloads still in progress, to tidy up if one fails. */
  const diskTargets = useRef(new Map<string, DiskTarget>());

  useEffect(() => {
    let cancelled = false;
    const cleanups: Array<() => void> = [];
    leftRef.current = false;
    /** Set when the page was hidden as if closing (pagehide). If it comes back anyway, start over. */
    let leftOnHide = false;
    let hiddenAt: number | null = null;
    setStatus("loading");
    setError(null);

    // Tokens for leaving when the page closes, kept fresh ahead of time: nothing can wait for one then.
    const refreshToken = () => {
      void auth.currentUser
        ?.getIdToken()
        .then((t) => {
          tokenRef.current = t;
        })
        .catch(() => undefined);
      void appCheckHeaders().then((h) => {
        appCheckRef.current = h;
      });
    };

    (async () => {
      try {
        const selfUid = await ensureAuth();
        if (cancelled) return;
        const name = getStoredName();
        const joined = await joinRoom(roomId, selfUid, name);
        if (cancelled) return;
        if (!joined.ok) {
          setStatus(joined.reason);
          return;
        }

        slotRef.current = joined.slot;
        setSelfSlot(joined.slot);
        uidRef.current = selfUid;
        setUid(selfUid);
        refreshToken();
        const tokenTimer = setInterval(refreshToken, TOKEN_REFRESH_MS);
        cleanups.push(() => clearInterval(tokenTimer));
        // Files this device listed before a reload cannot be read any more: take them down.
        void clearOwnOffers(roomId, selfUid).catch(() => undefined);

        const pendingTransfers = new Map<string, TransferInfo>();
        let flushTimer: ReturnType<typeof setTimeout> | null = null;
        const flush = () => {
          flushTimer = null;
          setTransfers([...pendingTransfers.values()].sort((a, b) => b.startedAt - a.startedAt));
        };

        // Who holds which slot, kept current from the members snapshot before PeerManager hears of it.
        const slots = new Map<string, string>();
        const manager = new PeerManager({
          selfUid,
          signaling: createFirestoreSignaling(roomId, selfUid, (peerUid) => slots.get(peerUid)),
          getLocalFile: (offerId) => localFiles.current.get(offerId),
          onPeer: (info) => setPeers((prev) => ({ ...prev, [info.uid]: info })),
          onTransfer: (info) => {
            pendingTransfers.set(info.id, info);
            if (!flushTimer) flushTimer = setTimeout(flush, 150);
            const target = diskTargets.current.get(info.id);
            if (target && (info.status === "done" || info.status === "error" || info.status === "cancelled")) {
              diskTargets.current.delete(info.id);
              if (info.status !== "done") void target.discard();
            }
          },
        });
        managerRef.current = manager;
        cleanups.push(() => {
          if (flushTimer) clearTimeout(flushTimer);
          manager.close();
          managerRef.current = null;
        });

        let wasMember = false;
        let roomGone = false;
        let rejoining = false;
        let droppingExtras = false;

        // This device lost its slot without leaving or being removed (a reload raced with the
        // page-close cleanup, for example). Take a slot again instead of silently dropping out.
        const rejoin = () => {
          if (rejoining) return;
          rejoining = true;
          joinRoom(roomId, selfUid, name)
            .then((r) => {
              if (cancelled || leftRef.current || roomGone) return;
              if (r.ok) {
                slotRef.current = r.slot;
                setSelfSlot(r.slot);
              } else {
                setStatus(r.reason === "banned" ? "removed" : r.reason);
              }
            })
            .catch(() => {
              if (!cancelled) setNotice("Lost this device's place in the room. Reload the page to rejoin.");
            })
            .finally(() => {
              rejoining = false;
            });
        };

        cleanups.push(
          watchDoc(doc(db, "rooms", roomId), (snap) => {
            if (snap.exists()) {
              const data = parseRoom(snap.id, snap.data());
              hostUidRef.current = data.hostUid;
              createdAtRef.current = data.createdAtMs;
              bannedRef.current = data.banned;
              setRoom(data);
              return;
            }
            // The host closed the room: stop every transfer and clear what this device left behind.
            if (leftRef.current || roomGone) return;
            roomGone = true;
            manager.close();
            setStatus("ended");
            void clearSentSignals(roomId, selfUid).catch(() => undefined);
          }),
          watchQuery(collection(db, "rooms", roomId, "members"), (snap) => {
            const list = snap.docs.map(parseMember);
            const own = list.filter((m) => m.uid === selfUid);
            const self = own.find((m) => m.slot === slotRef.current) ?? own[0];

            if (self && self.slot !== slotRef.current) {
              slotRef.current = self.slot;
              setSelfSlot(self.slot);
            }
            slots.clear();
            for (const m of oneEntryPerDevice(list, selfUid, slotRef.current)) slots.set(m.uid, m.slot);
            setMembers(oneEntryPerDevice(list, selfUid, slotRef.current));

            if (!self) {
              // Closing the room deletes every member too; that is not the same as being removed.
              if (!wasMember || leftRef.current || roomGone) return;
              if (bannedRef.current.includes(selfUid)) setStatus("removed");
              else rejoin();
              return;
            }
            wasMember = true;
            // One device, one slot: free any other slot this device still holds.
            if (own.length > 1 && !droppingExtras) {
              droppingExtras = true;
              void dropExtraSlots(roomId, selfUid, self.slot, list)
                .catch(() => undefined)
                .finally(() => {
                  droppingExtras = false;
                });
            }
            if (self.joinedAt !== null) {
              manager.syncMembers(
                list.map((m) => ({ uid: m.uid, joinedAt: m.joinedAt })),
                self.joinedAt
              );
            }
          }),
          watchQuery(query(collection(db, "rooms", roomId, "offers"), orderBy("createdAt", "desc")), (snap) => {
            offerIdsRef.current = new Set(snap.docs.map((d) => d.id));
            setOffers(snap.docs.map(parseOffer));
          })
        );
        setStatus("ready");
      } catch (e) {
        if (cancelled) return;
        const code = (e as { code?: string }).code;
        setError(
          code === "auth/operation-not-allowed" || code === "auth/admin-restricted-operation"
            ? "Anonymous sign-in is not enabled for this Firebase project."
            : code === "permission-denied"
              ? "Access was denied. The Firestore security rules may not be deployed."
              : code === "join-failed"
                ? "Could not join the room. Reload the page to try again."
                : "Could not open the room. Check your connection and try again."
        );
        setStatus("error");
      }
    })();

    // Closing or reloading the page leaves the room, with a request that survives the page.
    const onPageHide = () => {
      const slot = slotRef.current;
      const self = uidRef.current;
      if (!slot || !self || leftRef.current) return;
      leftRef.current = true;
      leftOnHide = true;
      if (tokenRef.current) leaveOnUnload(roomId, slot, localFiles.current.keys(), tokenRef.current, appCheckRef.current);
      else void leaveRoom(roomId, slot, self).catch(() => undefined);
    };
    // Back from the browser's page cache, or from a pagehide that did not end the page: rejoin cleanly.
    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted || leftOnHide) window.location.reload();
    };
    // Back on the page (or the network is back): let listeners and connections catch up.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (leftOnHide) {
        window.location.reload();
        return;
      }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      refreshToken();
      if (away > RECONNECT_AFTER_HIDDEN_MS) void reconnectFirestore().catch(() => undefined);
      managerRef.current?.nudge();
    };
    const onOnline = () => {
      void reconnectFirestore().catch(() => undefined);
      managerRef.current?.nudge();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);

    return () => {
      cancelled = true;
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
      cleanups.forEach((fn) => fn());
    };
  }, [roomId]);

  // Keep the screen on while files are moving: a phone that locks mid-transfer drops the connection.
  const transferring = transfers.some((t) => t.status === "active" || t.status === "requesting");
  useEffect(() => {
    if (!transferring || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let stopped = false;
    const acquire = () => {
      if (document.visibilityState !== "visible" || (lock && !lock.released)) return;
      navigator.wakeLock
        .request("screen")
        .then((l) => {
          if (stopped) void l.release();
          else lock = l;
        })
        .catch(() => undefined);
    };
    acquire();
    // The browser releases the lock whenever the page is hidden; take it again on return.
    document.addEventListener("visibilitychange", acquire);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", acquire);
      void lock?.release().catch(() => undefined);
    };
  }, [transferring]);

  const addFiles = useCallback(
    async (files: File[]) => {
      if (!uid || !selfSlot) return;
      if (createdAtRef.current !== null && !isActive(createdAtRef.current, Date.now())) {
        setNotice(`A room takes new files for ${ACTIVE_MINUTES} minutes. Create a new room to share more.`);
        return;
      }
      // Ids this device just used count as taken even before the snapshot reports them.
      const taken = new Set([...offerIdsRef.current, ...localFiles.current.keys()]);
      for (const file of files) {
        if (file.size === 0) {
          setNotice(`"${file.name}" is empty and cannot be shared.`);
          continue;
        }
        const offerId = localFiles.current.size < MAX_OFFERS_PER_MEMBER ? freeOfferId(selfSlot, taken) : null;
        if (!offerId) {
          setNotice(`You can share up to ${MAX_OFFERS_PER_MEMBER} files at a time.`);
          break;
        }
        taken.add(offerId);
        try {
          const id = await addOffer(roomId, offerId, selfSlot, uid, {
            name: sanitizeFilename(file.name),
            size: file.size,
            type: file.type,
          });
          localFiles.current.set(id, file);
          setLocalOfferIds(new Set(localFiles.current.keys()));
        } catch {
          setNotice(`Could not share "${file.name}".`);
        }
      }
    },
    [roomId, uid, selfSlot]
  );

  const unshare = useCallback(
    async (offerId: string) => {
      localFiles.current.delete(offerId);
      setLocalOfferIds(new Set(localFiles.current.keys()));
      await removeOffer(roomId, offerId).catch(() => undefined);
    },
    [roomId]
  );

  const download = useCallback(
    async (offer: Offer) => {
      const manager = managerRef.current;
      if (!manager) return;
      const name = sanitizeFilename(offer.name);
      const start = (makeSink: (meta: ReceiveMeta) => FileSink | Promise<FileSink>): string | null => {
        try {
          return manager.download(offer.ownerUid, { id: offer.id, name, size: offer.size }, makeSink);
        } catch (e) {
          setNotice(e instanceof Error ? e.message : "Could not start the download.");
          return null;
        }
      };

      if (supportsDirectSave()) {
        let target: DiskTarget;
        try {
          // Opens the save dialog; must run directly inside the click handler.
          target = await pickSaveTarget(name);
        } catch (e) {
          if ((e as Error).name !== "AbortError") setNotice("Could not open the save dialog.");
          return;
        }
        // The file is opened for writing only once the data starts to arrive.
        const id = start(() => target.open());
        if (id) diskTargets.current.set(id, target);
        else void target.discard();
        return;
      }

      if (offer.size > MAX_MEMORY_BYTES) {
        setNotice("This browser cannot save files larger than 1 GB. Use Chrome or Edge on a computer.");
        return;
      }
      // Without direct save the file arrives in memory. Keep it for a Save button: by the time it
      // has arrived the tap is long past, and Safari may block a download the person did not start.
      // On iPhone, Save opens the share sheet (Save Image goes to Photos), so do not start a
      // download there; elsewhere try one straight away and keep the button as a fallback.
      let transferId: string | null = null;
      transferId = start((meta) =>
        createMemorySink(sanitizeFilename(meta.name), meta.type, (blob, fileName) => {
          if (!transferId) return;
          keptFiles.current.set(transferId, { blob, name: fileName });
          setSavable(new Set(keptFiles.current.keys()));
          if (!isIOS()) saveBlob(blob, fileName);
        })
      );
    },
    []
  );

  /** Save a file that arrived in memory. Runs from the Save button's click. */
  const saveFile = useCallback((transferId: string) => {
    const kept = keptFiles.current.get(transferId);
    if (!kept) return;
    void saveReceived(kept.blob, kept.name, isIOS()).catch(() => setNotice("Could not save the file."));
  }, []);

  const cancelTransfer = useCallback((id: string) => managerRef.current?.cancel(id), []);
  const retryPeer = useCallback((peerUid: string) => managerRef.current?.retry(peerUid), []);

  // Pressing Leave as host closes the room for everyone; anyone else just leaves.
  // (A refresh or closed tab goes through onPageHide instead, which never closes the room.)
  const leave = useCallback(async () => {
    const slot = slotRef.current;
    const self = uidRef.current;
    if (!slot || !self || leftRef.current) return;
    leftRef.current = true;
    if (hostUidRef.current === self) {
      await closeRoom(roomId, self).catch(() => leaveRoom(roomId, slot, self)).catch(() => undefined);
    } else {
      await leaveRoom(roomId, slot, self).catch(() => undefined);
    }
  }, [roomId]);

  const hostActions = useMemo(
    () => ({
      setLocked: (locked: boolean) => setLocked(roomId, locked).catch(() => setNotice("Could not update the room.")),
      extend: () => extendRoom(roomId, room?.extraMinutes ?? 0).catch(() => setNotice("Could not extend the room.")),
      remove: (member: Member) => removeMember(roomId, member).catch(() => setNotice("Could not remove that member.")),
    }),
    [roomId, room?.extraMinutes]
  );

  return {
    status,
    error,
    notice,
    dismissNotice: () => setNotice(null),
    uid,
    room,
    members,
    offers,
    peers,
    transfers,
    localOfferIds,
    savable,
    isHost: Boolean(uid && room && room.hostUid === uid),
    addFiles,
    unshare,
    download,
    saveFile,
    cancelTransfer,
    retryPeer,
    leave,
    hostActions,
  };
}
