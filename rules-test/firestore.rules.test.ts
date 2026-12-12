import { readFileSync } from "node:fs";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  Timestamp,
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
  type Firestore,
} from "firebase/firestore";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";

/**
 * Run with the Firestore emulator: `npm run test:rules` (needs Java 21 or newer).
 */

const ROOM = "3f6c1b0e-6d1c-4a52-9c7b-2d3a4f5e6a7b";
const TOMORROW = () => Timestamp.fromMillis(Date.now() + 86_400_000);

let env: RulesTestEnvironment;

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-debdrop",
    firestore: { rules: readFileSync("firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 },
  });
});

afterAll(async () => {
  await env.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
});

const as = (uid: string) => env.authenticatedContext(uid).firestore();
const anon = () => env.unauthenticatedContext().firestore();

async function seedRoom(overrides: Record<string, unknown> = {}) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "rooms", ROOM), {
      hostUid: "host",
      createdAt: Timestamp.now(),
      deleteAt: TOMORROW(),
      locked: false,
      extraMinutes: 0,
      banned: [],
      ...overrides,
    });
  });
}

async function seedMember(slot: string, uid: string) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "rooms", ROOM, "members", slot), {
      uid,
      name: "Seeded",
      joinedAt: Timestamp.now(),
      deleteAt: TOMORROW(),
    });
  });
}

const newRoom = (uid: string, extra: Record<string, unknown> = {}) => ({
  hostUid: uid,
  createdAt: serverTimestamp(),
  deleteAt: TOMORROW(),
  locked: false,
  extraMinutes: 0,
  banned: [],
  ...extra,
});

/** Creates a room the way the app does: in one batch with the host's limits record. */
function createRoomAs(db: ReturnType<typeof as>, uid: string, room: Record<string, unknown>, id = ROOM, limitsUid = uid) {
  // The test contexts hand out the compat Firestore type; at runtime it works with the modular API.
  const batch = writeBatch(db as unknown as Firestore);
  batch.set(doc(db, "rooms", id), room);
  batch.set(doc(db, "limits", limitsUid), { lastRoomAt: serverTimestamp(), deleteAt: TOMORROW() });
  return batch.commit();
}

async function seedLimit(uid: string, secondsAgo: number) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "limits", uid), {
      lastRoomAt: Timestamp.fromMillis(Date.now() - secondsAgo * 1000),
      deleteAt: TOMORROW(),
    });
  });
}

const memberDoc = (uid: string, extra: Record<string, unknown> = {}) => ({
  uid,
  name: "Guest",
  joinedAt: serverTimestamp(),
  deleteAt: TOMORROW(),
  ...extra,
});

describe("rooms", () => {
  it("lets a signed-in user create a room they host", async () => {
    await assertSucceeds(createRoomAs(as("alice"), "alice", newRoom("alice")));
  });

  it("rejects anonymous visitors without a session", async () => {
    await assertFails(createRoomAs(anon(), "alice", newRoom("alice")));
  });

  it("rejects naming someone else as host, a locked start or a non-uuid id", async () => {
    await assertFails(createRoomAs(as("alice"), "alice", newRoom("bob")));
    await assertFails(createRoomAs(as("alice"), "alice", newRoom("alice", { locked: true })));
    await assertFails(createRoomAs(as("alice"), "alice", newRoom("alice"), "short"));
  });

  it("rejects extra fields and a client-chosen creation time", async () => {
    await assertFails(createRoomAs(as("alice"), "alice", newRoom("alice", { admin: true })));
    await assertFails(createRoomAs(as("alice"), "alice", newRoom("alice", { createdAt: Timestamp.now() })));
  });

  it("allows reading a room by id but never listing rooms", async () => {
    await seedRoom();
    await assertSucceeds(getDoc(doc(as("bob"), "rooms", ROOM)));
    await assertFails(getDocs(collection(as("bob"), "rooms")));
  });

  it("lets only the host lock, extend and ban", async () => {
    await seedRoom();
    await assertSucceeds(updateDoc(doc(as("host"), "rooms", ROOM), { locked: true }));
    await assertSucceeds(updateDoc(doc(as("host"), "rooms", ROOM), { extraMinutes: 20 }));
    await assertSucceeds(updateDoc(doc(as("host"), "rooms", ROOM), { banned: ["troll"] }));
    await assertFails(updateDoc(doc(as("bob"), "rooms", ROOM), { locked: true }));
  });

  it("keeps extensions within fifty minutes and never shortens them", async () => {
    await seedRoom({ extraMinutes: 30 });
    await assertFails(updateDoc(doc(as("host"), "rooms", ROOM), { extraMinutes: 60 }));
    await assertFails(updateDoc(doc(as("host"), "rooms", ROOM), { extraMinutes: 10 }));
    await assertSucceeds(updateDoc(doc(as("host"), "rooms", ROOM), { extraMinutes: 50 }));
  });

  it("does not allow changing the host", async () => {
    await seedRoom();
    await assertFails(updateDoc(doc(as("host"), "rooms", ROOM), { hostUid: "bob" }));
  });

  it("lets only the host delete the room", async () => {
    await seedRoom();
    await assertFails(deleteDoc(doc(as("bob"), "rooms", ROOM)));
    await assertFails(deleteDoc(doc(anon(), "rooms", ROOM)));
    await assertSucceeds(deleteDoc(doc(as("host"), "rooms", ROOM)));
  });
});

describe("room cooldown", () => {
  const OTHER_ROOM = "a91d27c4-0b5e-4f13-8e6a-c2f9d04b7135";

  it("refuses a room created without the limits record", async () => {
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM), newRoom("alice")));
  });

  it("allows one room every 10 seconds per user", async () => {
    await seedLimit("alice", 5);
    await assertFails(createRoomAs(as("alice"), "alice", newRoom("alice")));
    await env.clearFirestore();
    await seedLimit("alice", 11);
    await assertSucceeds(createRoomAs(as("alice"), "alice", newRoom("alice")));
    // Straight after that one, the next is refused.
    await assertFails(createRoomAs(as("alice"), "alice", newRoom("alice"), OTHER_ROOM));
  });

  it("does not let a user move someone else's record or set their own time", async () => {
    await assertFails(createRoomAs(as("alice"), "alice", newRoom("alice"), ROOM, "bob"));
    await assertFails(setDoc(doc(as("alice"), "limits", "alice"), { lastRoomAt: Timestamp.fromMillis(0), deleteAt: TOMORROW() }));
    await assertFails(
      setDoc(doc(as("alice"), "limits", "alice"), { lastRoomAt: serverTimestamp(), deleteAt: TOMORROW(), extra: 1 })
    );
  });

  it("keeps each user's record private and never deletable", async () => {
    await seedLimit("alice", 60);
    await assertSucceeds(getDoc(doc(as("alice"), "limits", "alice")));
    await assertFails(getDoc(doc(as("bob"), "limits", "alice")));
    await assertFails(getDocs(collection(as("alice"), "limits")));
    await assertFails(deleteDoc(doc(as("alice"), "limits", "alice")));
  });
});

describe("members", () => {
  it("lets people join open slots and caps the room at eight", async () => {
    await seedRoom();
    await assertSucceeds(setDoc(doc(as("alice"), "rooms", ROOM, "members", "m0"), memberDoc("alice")));
    await assertSucceeds(setDoc(doc(as("bob"), "rooms", ROOM, "members", "m1"), memberDoc("bob")));
    await assertFails(setDoc(doc(as("carol"), "rooms", ROOM, "members", "m8"), memberDoc("carol")));
  });

  it("does not let a second person take an occupied slot", async () => {
    await seedRoom();
    await seedMember("m0", "alice");
    await assertFails(setDoc(doc(as("bob"), "rooms", ROOM, "members", "m0"), memberDoc("bob")));
  });

  it("does not let someone join under another person's uid", async () => {
    await seedRoom();
    await assertFails(setDoc(doc(as("mallory"), "rooms", ROOM, "members", "m0"), memberDoc("alice")));
  });

  it("refuses new members once the room is locked or past its join window", async () => {
    await seedRoom({ locked: true });
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "members", "m0"), memberDoc("alice")));

    await env.clearFirestore();
    await seedRoom({ createdAt: Timestamp.fromMillis(Date.now() - 20 * 60_000) });
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "members", "m0"), memberDoc("alice")));
  });

  it("accepts members again after the host extends the window", async () => {
    await seedRoom({ createdAt: Timestamp.fromMillis(Date.now() - 20 * 60_000), extraMinutes: 20 });
    await assertSucceeds(setDoc(doc(as("alice"), "rooms", ROOM, "members", "m0"), memberDoc("alice")));
  });

  it("refuses banned users", async () => {
    await seedRoom({ banned: ["troll"] });
    await assertFails(setDoc(doc(as("troll"), "rooms", ROOM, "members", "m0"), memberDoc("troll")));
  });

  it("lets a member rejoin by refreshing joinedAt even when the room is locked", async () => {
    await seedRoom({ locked: true });
    await seedMember("m0", "alice");
    await assertSucceeds(updateDoc(doc(as("alice"), "rooms", ROOM, "members", "m0"), { joinedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(as("alice"), "rooms", ROOM, "members", "m0"), { joinedAt: Timestamp.now() }));
    await assertFails(updateDoc(doc(as("bob"), "rooms", ROOM, "members", "m0"), { joinedAt: serverTimestamp() }));
  });

  it("lets members leave and the host remove others, but nobody else", async () => {
    await seedRoom();
    await seedMember("m0", "alice");
    await seedMember("m1", "bob");
    await assertFails(deleteDoc(doc(as("bob"), "rooms", ROOM, "members", "m0")));
    await assertSucceeds(deleteDoc(doc(as("host"), "rooms", ROOM, "members", "m0")));
    await assertSucceeds(deleteDoc(doc(as("bob"), "rooms", ROOM, "members", "m1")));
  });
});

describe("offers", () => {
  const offer = (uid: string, slot: string, extra: Record<string, unknown> = {}) => ({
    ownerUid: uid,
    slot,
    name: "report.pdf",
    size: 1024,
    type: "application/pdf",
    createdAt: serverTimestamp(),
    deleteAt: TOMORROW(),
    ...extra,
  });

  beforeEach(async () => {
    await seedRoom();
    await seedMember("m0", "alice");
  });

  it("lets a member share a file", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-0"), offer("alice", "m0")));
  });

  it("rejects people who are not members, or who claim someone else's slot", async () => {
    await assertFails(setDoc(doc(as("mallory"), "rooms", ROOM, "offers", "m1-0"), offer("mallory", "m1")));
    await assertFails(setDoc(doc(as("mallory"), "rooms", ROOM, "offers", "m0-0"), offer("mallory", "m0")));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-0"), offer("bob", "m0")));
  });

  it("rejects malformed offers", async () => {
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-0"), offer("alice", "m0", { size: -1 })));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-0"), offer("alice", "m0", { name: "" })));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-0"), offer("alice", "m0", { name: "x".repeat(300) })));
  });

  it("caps each member at 30 files through the offer id", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-29"), offer("alice", "m0")));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-30"), offer("alice", "m0")));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-05"), offer("alice", "m0")));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "random-id"), offer("alice", "m0")));
    // Another member's numbering, and reusing a taken id, are both refused.
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m1-0"), offer("alice", "m0")));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-29"), offer("alice", "m0")));
  });

  it("takes no new files once the room is more than 70 minutes old", async () => {
    await env.clearFirestore();
    await seedRoom({ createdAt: Timestamp.fromMillis(Date.now() - 71 * 60_000) });
    await seedMember("m0", "alice");
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "offers", "m0-0"), offer("alice", "m0")));
  });

  it("lets the owner or the host remove an offer, but nobody else", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "rooms", ROOM, "offers", "o1"), {
        ownerUid: "alice",
        slot: "m0",
        name: "a",
        size: 1,
        type: "",
        createdAt: Timestamp.now(),
        deleteAt: TOMORROW(),
      });
    });
    await assertFails(deleteDoc(doc(as("bob"), "rooms", ROOM, "offers", "o1")));
    await assertSucceeds(deleteDoc(doc(as("host"), "rooms", ROOM, "offers", "o1")));
  });
});

describe("signals", () => {
  const SLOT_OF: Record<string, string> = { alice: "m0", bob: "m1" };
  const signal = (from: string, to: string, slot: string, extra: Record<string, unknown> = {}) => ({
    from,
    to,
    slot,
    toSlot: SLOT_OF[to] ?? "m7",
    kind: "offer",
    session: "abc123",
    sdp: "v=0",
    ts: Date.now(),
    deleteAt: TOMORROW(),
    ...extra,
  });

  beforeEach(async () => {
    await seedRoom();
    await seedMember("m0", "alice");
    await seedMember("m1", "bob");
  });

  it("lets a member send a handshake message to another member", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("alice", "bob", "m0")));
  });

  it("only delivers to someone who holds a slot in the room right now", async () => {
    // A made-up recipient, a slot that holds someone else, an empty slot, and messages to oneself.
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("alice", "ghost", "m0", { toSlot: "m1" })));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("alice", "bob", "m0", { toSlot: "m0" })));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("alice", "bob", "m0", { toSlot: "m5" })));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("alice", "alice", "m0")));
    const noSlot = Object.fromEntries(Object.entries(signal("alice", "bob", "m0")).filter(([k]) => k !== "toSlot"));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), noSlot));
  });

  it("refuses oversized handshakes", async () => {
    await assertSucceeds(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("alice", "bob", "m0", { sdp: "x".repeat(8000) })));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s2"), signal("alice", "bob", "m0", { sdp: "x".repeat(8001) })));
  });

  it("takes no new handshakes once the room is more than 70 minutes old", async () => {
    await env.clearFirestore();
    await seedRoom({ createdAt: Timestamp.fromMillis(Date.now() - 71 * 60_000) });
    await seedMember("m0", "alice");
    await seedMember("m1", "bob");
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("alice", "bob", "m0")));
  });

  it("rejects spoofed senders and non-members", async () => {
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("bob", "alice", "m1")));
    await assertFails(setDoc(doc(as("mallory"), "rooms", ROOM, "signals", "s1"), signal("mallory", "bob", "m2")));
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("alice", "bob", "m0", { kind: "evil" })));
  });

  it("lets only the recipient read and consume a message", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "rooms", ROOM, "signals", "s1"), signal("alice", "bob", "m0"));
    });
    const own = query(collection(as("bob"), "rooms", ROOM, "signals"), where("to", "==", "bob"));
    await assertSucceeds(getDocs(own));
    await assertFails(getDoc(doc(as("mallory"), "rooms", ROOM, "signals", "s1")));
    await assertFails(getDocs(query(collection(as("mallory"), "rooms", ROOM, "signals"), where("to", "==", "bob"))));
    await assertSucceeds(deleteDoc(doc(as("bob"), "rooms", ROOM, "signals", "s1")));
  });

  it("lets the sender find and clear its own unread messages, but not anyone else's", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "rooms", ROOM, "signals", "s1"), signal("alice", "bob", "m0"));
      await setDoc(doc(ctx.firestore(), "rooms", ROOM, "signals", "s2"), signal("bob", "alice", "m1"));
    });
    const sent = query(collection(as("alice"), "rooms", ROOM, "signals"), where("from", "==", "alice"));
    await assertSucceeds(getDocs(sent));
    await assertSucceeds(deleteDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1")));
    // The host may not read or delete messages between other members: they hold network addresses.
    await assertFails(getDocs(query(collection(as("host"), "rooms", ROOM, "signals"), where("from", "==", "bob"))));
    await assertFails(deleteDoc(doc(as("host"), "rooms", ROOM, "signals", "s2")));
    await assertFails(deleteDoc(doc(as("mallory"), "rooms", ROOM, "signals", "s2")));
  });

  it("stops a removed member from sending", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await deleteDoc(doc(ctx.firestore(), "rooms", ROOM, "members", "m0"));
    });
    await assertFails(setDoc(doc(as("alice"), "rooms", ROOM, "signals", "s1"), signal("alice", "bob", "m0")));
  });
});
