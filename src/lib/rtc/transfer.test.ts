import { describe, expect, it } from "vitest";
import {
  CHUNK_SIZE,
  HIGH_WATER,
  receiveFile,
  sendFile,
  TransferCancelled,
  TransferError,
  type ChannelLike,
  type FileSink,
} from "./transfer";

/** In-memory stand-in for one end of an RTCDataChannel with a real, draining send buffer. */
class FakeChannel implements ChannelLike {
  readyState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType = "blob";
  onmessage: ChannelLike["onmessage"] = null;
  onclose: ChannelLike["onclose"] = null;
  onerror: ChannelLike["onerror"] = null;
  onbufferedamountlow: ChannelLike["onbufferedamountlow"] = null;
  peer!: FakeChannel;
  maxBuffered = 0;
  /** When set, the channel closes itself after this many messages were delivered. */
  dropAfter: number | null = null;
  private delivered = 0;

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== "open") throw new Error("channel closed");
    const size = typeof data === "string" ? data.length : data.byteLength;
    this.bufferedAmount += size;
    this.maxBuffered = Math.max(this.maxBuffered, this.bufferedAmount);
    setTimeout(() => {
      if (this.readyState !== "open") return;
      this.bufferedAmount -= size;
      this.peer.onmessage?.({ data });
      this.delivered++;
      if (this.dropAfter !== null && this.delivered >= this.dropAfter) {
        this.close();
        return;
      }
      if (this.bufferedAmount <= this.bufferedAmountLowThreshold) this.onbufferedamountlow?.();
    }, 0);
  }

  close(): void {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    this.peer.readyState = "closed";
    setTimeout(() => {
      this.onclose?.();
      this.peer.onclose?.();
    }, 0);
  }
}

function pair(): { sender: FakeChannel; receiver: FakeChannel } {
  const sender = new FakeChannel();
  const receiver = new FakeChannel();
  sender.peer = receiver;
  receiver.peer = sender;
  return { sender, receiver };
}

function memorySink(): FileSink & { bytes: () => Uint8Array; closed: boolean; aborted: boolean } {
  const chunks: ArrayBuffer[] = [];
  const sink = {
    closed: false,
    aborted: false,
    async write(chunk: ArrayBuffer) {
      chunks.push(chunk);
    },
    async close() {
      sink.closed = true;
    },
    async abort() {
      sink.aborted = true;
    },
    bytes() {
      const total = chunks.reduce((n, c) => n + c.byteLength, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(new Uint8Array(c), offset);
        offset += c.byteLength;
      }
      return out;
    },
  };
  return sink;
}

function randomBytes(size: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size);
  for (let i = 0; i < size; i++) out[i] = (i * 31 + (i >> 8)) & 0xff;
  return out;
}

describe("file transfer over a data channel", () => {
  it("delivers a multi-megabyte file byte for byte and reports progress", async () => {
    const { sender, receiver } = pair();
    const data = randomBytes(3 * 1024 * 1024 + 123);
    const sink = memorySink();
    const sent: number[] = [];
    const received: number[] = [];

    const [, meta] = await Promise.all([
      sendFile(sender, new Blob([data]), "big.bin", { onProgress: (n) => sent.push(n) }),
      receiveFile(receiver, () => sink, { onProgress: (n) => received.push(n) }),
    ]);

    expect(meta).toEqual({ name: "big.bin", size: data.length, type: "" });
    expect(sink.closed).toBe(true);
    expect(Buffer.compare(Buffer.from(sink.bytes()), Buffer.from(data))).toBe(0);
    expect(sent.at(-1)).toBe(data.length);
    expect(received.at(-1)).toBe(data.length);
    expect(sent).toEqual([...sent].sort((a, b) => a - b));
  });

  it("never queues more than the high-water mark plus one chunk", async () => {
    const { sender, receiver } = pair();
    const data = randomBytes(8 * 1024 * 1024);

    await Promise.all([
      sendFile(sender, new Blob([data]), "x.bin"),
      receiveFile(receiver, () => memorySink()),
    ]);

    expect(sender.maxBuffered).toBeLessThanOrEqual(HIGH_WATER + CHUNK_SIZE);
  });

  it("transfers an empty file", async () => {
    const { sender, receiver } = pair();
    const sink = memorySink();
    const [, meta] = await Promise.all([
      sendFile(sender, new Blob([]), "empty.txt"),
      receiveFile(receiver, () => sink),
    ]);
    expect(meta.size).toBe(0);
    expect(sink.bytes().length).toBe(0);
  });

  it("stops the sender when it is cancelled", async () => {
    const { sender, receiver } = pair();
    const controller = new AbortController();
    const sink = memorySink();
    const data = randomBytes(8 * 1024 * 1024);

    const sending = sendFile(sender, new Blob([data]), "x.bin", {
      signal: controller.signal,
      onProgress: (n) => {
        if (n > 1024 * 1024) controller.abort();
      },
    });
    const receiving = receiveFile(receiver, () => sink);

    await expect(sending).rejects.toBeInstanceOf(TransferCancelled);
    await expect(receiving).rejects.toBeInstanceOf(TransferError);
    expect(sink.aborted).toBe(true);
  });

  it("stops the receiver when it is cancelled", async () => {
    const { sender, receiver } = pair();
    const controller = new AbortController();
    const sink = memorySink();
    const data = randomBytes(8 * 1024 * 1024);

    const sending = sendFile(sender, new Blob([data]), "x.bin");
    const receiving = receiveFile(receiver, () => sink, {
      signal: controller.signal,
      onProgress: (n) => {
        if (n > 1024 * 1024) controller.abort();
      },
    });

    await expect(receiving).rejects.toBeInstanceOf(TransferCancelled);
    await expect(sending).rejects.toBeInstanceOf(TransferError);
    expect(sink.aborted).toBe(true);
  });

  it("fails both sides when the connection drops mid-transfer", async () => {
    const { sender, receiver } = pair();
    sender.dropAfter = 20;
    const sink = memorySink();
    const data = randomBytes(4 * 1024 * 1024);

    const results = await Promise.allSettled([
      sendFile(sender, new Blob([data]), "x.bin"),
      receiveFile(receiver, () => sink),
    ]);

    expect(results[0].status).toBe("rejected");
    expect(results[1].status).toBe("rejected");
    expect(sink.closed).toBe(false);
  });

  it("rejects data that exceeds the announced size", async () => {
    const { sender, receiver } = pair();
    const sink = memorySink();
    const receiving = receiveFile(receiver, () => sink);

    sender.send(JSON.stringify({ t: "start", name: "a.bin", size: 10, type: "" }));
    sender.send(new Uint8Array(32).buffer);

    await expect(receiving).rejects.toThrow("more data than announced");
    expect(sink.closed).toBe(false);
  });

  it("rejects a transfer that ends early", async () => {
    const { sender, receiver } = pair();
    const receiving = receiveFile(receiver, () => memorySink());

    sender.send(JSON.stringify({ t: "start", name: "a.bin", size: 100, type: "" }));
    sender.send(new Uint8Array(10).buffer);
    sender.send(JSON.stringify({ t: "end" }));

    await expect(receiving).rejects.toThrow("before all data arrived");
  });

  it("rejects an invalid header", async () => {
    const { sender, receiver } = pair();
    const receiving = receiveFile(receiver, () => memorySink());
    sender.send(JSON.stringify({ t: "start", name: "a.bin", size: -5, type: "" }));
    await expect(receiving).rejects.toThrow("Invalid file header");
  });
});
