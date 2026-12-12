import { Timestamp, addDoc, collection, deleteDoc, query, where } from "firebase/firestore";
import { db } from "../../app/firebase";
import { watchQuery } from "../watch";
import type { SignalKind, SignalMessage, Signaling } from "./signaling";

const KINDS: SignalKind[] = ["offer", "answer", "retry"];

/**
 * @param slotOf each member's current slot, this device's included. Rules check that the sender
 *   and the recipient hold the slots named in the message, so a message only goes between people
 *   in the room right now. Looked up on every send: a device that rejoins may get a new slot.
 */
export function createFirestoreSignaling(
  roomId: string,
  selfUid: string,
  slotOf: (uid: string) => string | undefined
): Signaling {
  const signals = collection(db, "rooms", roomId, "signals");

  return {
    async send(message) {
      const slot = slotOf(selfUid);
      const toSlot = slotOf(message.to);
      if (!slot) throw new Error("This device is not in the room right now.");
      if (!toSlot) throw new Error("That person is no longer in the room.");
      await addDoc(signals, {
        ...message,
        from: selfUid,
        slot,
        toSlot,
        ts: Date.now(),
        deleteAt: Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000),
      });
    },
    subscribe(handler) {
      return watchQuery(query(signals, where("to", "==", selfUid)), (snap) => {
        for (const change of snap.docChanges()) {
          if (change.type !== "added") continue;
          const d = change.doc.data();
          // Consume the message so it cannot be replayed on a later visit.
          void deleteDoc(change.doc.ref).catch(() => undefined);
          if (
            typeof d.from !== "string" ||
            typeof d.session !== "string" ||
            typeof d.sdp !== "string" ||
            typeof d.ts !== "number" ||
            !KINDS.includes(d.kind)
          ) {
            continue;
          }
          handler({ from: d.from, to: selfUid, kind: d.kind, session: d.session, sdp: d.sdp, ts: d.ts } satisfies SignalMessage);
        }
      });
    },
  };
}
