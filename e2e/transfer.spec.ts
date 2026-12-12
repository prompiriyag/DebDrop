import { expect, test, type BrowserContext, type Page } from "@playwright/test";

/**
 * Runs the real peer-to-peer layer (PeerManager, WebRTC data channels, the transfer protocol)
 * between browser tabs. Only the handshake transport differs from production: a BroadcastChannel
 * stands in for Firestore.
 */

const JOINED = { a: 1000, b: 2000, c: 3000 } as const;
type Who = keyof typeof JOINED;

async function openPeer(context: BrowserContext, room: string, uid: Who): Promise<Page> {
  const page = await context.newPage();
  await page.goto("/e2e/harness.html");
  await page.waitForFunction(() => "harness" in window);
  await page.evaluate(([r, u]) => window.harness.start(r as string, u as string), [room, uid]);
  return page;
}

async function connectAll(pages: Partial<Record<Who, Page>>) {
  const present = Object.keys(pages) as Who[];
  for (const uid of present) {
    const others = present.filter((o) => o !== uid).map((o) => ({ uid: o, joinedAt: JOINED[o] }));
    await pages[uid]!.evaluate(([members, self]) => window.harness.syncMembers(members, self), [others, JOINED[uid]] as const);
  }
  for (const uid of present) {
    for (const other of present.filter((o) => o !== uid)) {
      await expect
        .poll(() => pages[uid]!.evaluate((o) => window.harness.peer(o)?.status, other), { timeout: 20_000 })
        .toBe("connected");
    }
  }
}

const MB = 1024 * 1024;

test("two devices connect directly on the same machine", async ({ context }) => {
  const a = await openPeer(context, "pair", "a");
  const b = await openPeer(context, "pair", "b");
  await connectAll({ a, b });

  const kind = await b.evaluate(() => window.harness.peer("a")?.kind);
  expect(["local", "stun"]).toContain(kind);
});

test("transfers a file intact in both directions at once", async ({ context }) => {
  const a = await openPeer(context, "duplex", "a");
  const b = await openPeer(context, "duplex", "b");
  await connectAll({ a, b });

  const fromA = await a.evaluate(() => window.harness.addFile("fa", "from-a.bin", 5 * 1024 * 1024 + 17, 11));
  const fromB = await b.evaluate(() => window.harness.addFile("fb", "from-b.bin", 3 * 1024 * 1024 + 5, 22));

  const [gotOnB, gotOnA] = await Promise.all([
    b.evaluate((size) => window.harness.download("a", "fa", "from-a.bin", size), 5 * MB + 17),
    a.evaluate((size) => window.harness.download("b", "fb", "from-b.bin", size), 3 * MB + 5),
  ]);

  expect(gotOnB.sha256).toBe(fromA);
  expect(gotOnB.size).toBe(5 * MB + 17);
  expect(gotOnA.sha256).toBe(fromB);
  expect(gotOnA.size).toBe(3 * MB + 5);
});

test("a group of three: one device downloads from two others at once", async ({ context }) => {
  const a = await openPeer(context, "group", "a");
  const b = await openPeer(context, "group", "b");
  const c = await openPeer(context, "group", "c");
  await connectAll({ a, b, c });

  const hashA = await a.evaluate(() => window.harness.addFile("fa", "a.bin", 2 * 1024 * 1024, 1));
  const hashB = await b.evaluate(() => window.harness.addFile("fb", "b.bin", 2 * 1024 * 1024, 2));

  const [fromA, fromB] = await c.evaluate(
    (size) =>
      Promise.all([
        window.harness.download("a", "fa", "a.bin", size),
        window.harness.download("b", "fb", "b.bin", size),
      ]),
    2 * MB
  );

  expect(fromA.sha256).toBe(hashA);
  expect(fromB.sha256).toBe(hashB);
});

test("moves a 64 MB file without stalling", async ({ context }) => {
  test.setTimeout(120_000);
  const a = await openPeer(context, "large", "a");
  const b = await openPeer(context, "large", "b");
  await connectAll({ a, b });

  const size = 64 * MB;
  const expected = await a.evaluate((s) => window.harness.addFile("big", "big.bin", s, 99), size);

  const started = Date.now();
  const result = await b.evaluate((s) => window.harness.download("a", "big", "big.bin", s), size);
  const seconds = (Date.now() - started) / 1000;

  expect(result.sha256).toBe(expected);
  expect(result.size).toBe(size);
  console.log(`64 MB transferred in ${seconds.toFixed(1)}s (${(64 / seconds).toFixed(1)} MB/s, includes hashing)`);
});

test("the receiver can cancel a transfer in progress and the sender stops too", async ({ context }) => {
  const a = await openPeer(context, "cancel", "a");
  const b = await openPeer(context, "cancel", "b");
  await connectAll({ a, b });

  await a.evaluate(() => window.harness.addFile("big", "big.bin", 256 * 1024 * 1024, 7));
  const id = await b.evaluate((s) => window.harness.startDownload("a", "big", "big.bin", s), 256 * MB);

  await expect
    .poll(() => b.evaluate((t) => window.harness.transfer(t)?.transferred ?? 0, id), { timeout: 20_000 })
    .toBeGreaterThan(MB);
  await b.evaluate((t) => window.harness.cancel(t), id);

  await expect.poll(() => b.evaluate((t) => window.harness.transfer(t)?.status, id)).toBe("cancelled");
  await expect
    .poll(() => a.evaluate(() => window.harness.transfersList().map((t) => t.status)), { timeout: 10_000 })
    .toEqual(["cancelled"]);
});

test("asking for a file that is no longer shared fails with a clear reason", async ({ context }) => {
  const a = await openPeer(context, "missing", "a");
  const b = await openPeer(context, "missing", "b");
  await connectAll({ a, b });

  const id = await b.evaluate(() => window.harness.startDownload("a", "ghost", "ghost.bin", 10));
  await expect.poll(() => b.evaluate((t) => window.harness.transfer(t)?.status, id)).toBe("error");
  const error = await b.evaluate((t) => window.harness.transfer(t)?.error, id);
  expect(error).toBe("File is no longer available");
});

test("refuses a file whose size differs from the one listed in the room", async ({ context }) => {
  const a = await openPeer(context, "mismatch", "a");
  const b = await openPeer(context, "mismatch", "b");
  await connectAll({ a, b });

  await a.evaluate(() => window.harness.addFile("f", "f.bin", 2 * 1024 * 1024, 3));
  // The room listed a smaller file than the sender actually streams.
  const id = await b.evaluate(() => window.harness.startDownload("a", "f", "f.bin", 1024));
  await expect.poll(() => b.evaluate((t) => window.harness.transfer(t)?.status, id), { timeout: 15_000 }).toBe("error");
  const error = await b.evaluate((t) => window.harness.transfer(t)?.error, id);
  expect(error).toBe("The file sent does not match the one listed in the room");
});

test("limits how many uploads one device can pull at the same time", async ({ context }) => {
  const a = await openPeer(context, "flood", "a");
  const b = await openPeer(context, "flood", "b");
  await connectAll({ a, b });

  await a.evaluate(() => window.harness.addFile("big", "big.bin", 256 * 1024 * 1024, 5));
  const ids: string[] = [];
  for (let i = 0; i < 4; i++) {
    ids.push(await b.evaluate((s) => window.harness.startDownload("a", "big", "big.bin", s), 256 * MB));
    await expect
      .poll(() => b.evaluate((t) => window.harness.transfer(t)?.status, ids[i]!), { timeout: 15_000 })
      .not.toBe("requesting");
  }
  const statuses = await b.evaluate((list) => list.map((t) => window.harness.transfer(t)?.status), ids);
  expect(statuses.slice(0, 3)).toEqual(["active", "active", "active"]);
  expect(statuses[3]).toBe("error");
  for (const id of ids.slice(0, 3)) await b.evaluate((t) => window.harness.cancel(t), id);
});

test("an offer that arrives before the member list is held until the sender appears", async ({ context }) => {
  const a = await openPeer(context, "early", "a");
  const b = await openPeer(context, "early", "b");
  // b joined later, so it sends the offer; a has not seen b in its member list yet.
  await b.evaluate(() => window.harness.syncMembers([{ uid: "a", joinedAt: 1000 }], 2000));
  await a.waitForTimeout(1500);
  expect(await a.evaluate(() => window.harness.peer("b")?.status)).toBeUndefined();

  await a.evaluate(() => window.harness.syncMembers([{ uid: "b", joinedAt: 2000 }], 1000));
  await expect.poll(() => a.evaluate(() => window.harness.peer("b")?.status), { timeout: 20_000 }).toBe("connected");
});

test("someone who is not in the member list cannot connect", async ({ context }) => {
  const a = await openPeer(context, "outsider", "a");
  const b = await openPeer(context, "outsider", "b");
  await a.evaluate(() => window.harness.syncMembers([], 1000));
  await b.evaluate(() => window.harness.syncMembers([{ uid: "a", joinedAt: 1000 }], 2000));
  await a.waitForTimeout(5000);
  expect(await a.evaluate(() => window.harness.peer("b")?.status)).toBeUndefined();
  expect(await b.evaluate(() => window.harness.peer("a")?.status)).not.toBe("connected");
});

test("a device listed in two slots at once does not restart the connection", async ({ context }) => {
  const a = await openPeer(context, "twice", "a");
  const b = await openPeer(context, "twice", "b");
  await connectAll({ a, b });
  const before = await a.evaluate(() => window.harness.restarts("b"));

  // b briefly holds two slots, with two join times. Every member update lists both.
  for (let i = 0; i < 4; i++) {
    await a.evaluate(() =>
      window.harness.syncMembers(
        [
          { uid: "b", joinedAt: 2000 },
          { uid: "b", joinedAt: 2500 },
        ],
        1000
      )
    );
  }
  await a.waitForTimeout(1500);
  expect(await a.evaluate(() => window.harness.peer("b")?.status)).toBe("connected");
  // At most one restart, for the newer join time; not one per update.
  expect(await a.evaluate(() => window.harness.restarts("b"))).toBeLessThanOrEqual(before + 1);
});

test("reconnects by itself after a connection fails", async ({ context }) => {
  const a = await openPeer(context, "heal", "a");
  const b = await openPeer(context, "heal", "b");
  await connectAll({ a, b });

  // b joined later, so it is the side that starts the handshake again.
  await b.evaluate(() => window.harness.failPeer("a"));
  expect(await b.evaluate(() => window.harness.peer("a")?.status)).toBe("failed");
  await expect.poll(() => b.evaluate(() => window.harness.peer("a")?.status), { timeout: 15_000 }).toBe("connected");
  await expect.poll(() => a.evaluate(() => window.harness.peer("b")?.status), { timeout: 15_000 }).toBe("connected");

  // And from the other side, which asks the offerer to restart.
  await a.evaluate(() => window.harness.failPeer("b"));
  await expect.poll(() => a.evaluate(() => window.harness.peer("b")?.status), { timeout: 20_000 }).toBe("connected");
});
