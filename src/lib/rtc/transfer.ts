import type { XferStart } from "./protocol";

export const CHUNK_SIZE = 16 * 1024;
export const READ_BLOCK = 512 * 1024;
/** Stop queueing when this many bytes are waiting in the channel buffer. */
export const HIGH_WATER = 1024 * 1024;
/** Resume queueing once the buffer drains below this. */
export const LOW_WATER = 256 * 1024;
export const ACK_TIMEOUT_MS = 30_000;

/** The subset of RTCDataChannel the transfer code needs (also implemented by test fakes). */
export interface ChannelLike {
  readonly readyState: string;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  binaryType: string;
  send(data: string | ArrayBuffer): void;
  close(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onbufferedamountlow: (() => void) | null;
}

export interface FileSink {
  write(chunk: ArrayBuffer): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export class TransferError extends Error {}
export class TransferCancelled extends Error {
  constructor() {
    super("Cancelled");
  }
}

export interface SendOptions {
  onProgress?: (sentBytes: number) => void;
  signal?: AbortSignal;
}

export async function sendFile(ch: ChannelLike, file: File | Blob, name: string, opts: SendOptions = {}): Promise<void> {
  const { signal, onProgress } = opts;
  let dead = false;
  let ack: "done" | "error" | null = null;
  const wakers = new Set<() => void>();
  const wakeAll = () => [...wakers].forEach((w) => w());
  const kill = () => {
    dead = true;
    wakeAll();
  };

  ch.binaryType = "arraybuffer";
  ch.bufferedAmountLowThreshold = LOW_WATER;
  ch.onclose = kill;
  ch.onerror = kill;
  ch.onmessage = (ev) => {
    if (typeof ev.data !== "string") return;
    try {
      const m = JSON.parse(ev.data) as { t?: string };
      if (m.t === "done") ack = "done";
      else if (m.t === "error") ack = "error";
    } catch {
      /* ignore malformed acknowledgement */
    }
    wakeAll();
  };
  signal?.addEventListener("abort", kill, { once: true });

  const assertAlive = () => {
    if (signal?.aborted) throw new TransferCancelled();
    if (dead || ch.readyState !== "open") throw new TransferError("Connection lost");
  };

  const sleepUntilWoken = (ms?: number) =>
    new Promise<void>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        wakers.delete(done);
        if (timer) clearTimeout(timer);
        resolve();
      };
      wakers.add(done);
      if (ms !== undefined) timer = setTimeout(done, ms);
    });

  const drain = async () => {
    while (ch.bufferedAmount > HIGH_WATER) {
      assertAlive();
      await new Promise<void>((resolve) => {
        const done = () => {
          wakers.delete(done);
          ch.onbufferedamountlow = null;
          resolve();
        };
        wakers.add(done);
        ch.onbufferedamountlow = done;
      });
    }
    assertAlive();
  };

  try {
    assertAlive();
    const header: XferStart = { t: "start", name, size: file.size, type: file.type };
    ch.send(JSON.stringify(header));

    let sent = 0;
    for (let offset = 0; offset < file.size; offset += READ_BLOCK) {
      assertAlive();
      const block = await file.slice(offset, Math.min(offset + READ_BLOCK, file.size)).arrayBuffer();
      for (let pos = 0; pos < block.byteLength; pos += CHUNK_SIZE) {
        await drain();
        const piece = block.slice(pos, pos + CHUNK_SIZE);
        ch.send(piece);
        sent += piece.byteLength;
        onProgress?.(sent);
      }
    }

    ch.send(JSON.stringify({ t: "end" }));
    const deadline = Date.now() + ACK_TIMEOUT_MS;
    while (ack === null) {
      assertAlive();
      if (Date.now() >= deadline) throw new TransferError("Receiver did not confirm the transfer");
      await sleepUntilWoken(1000);
    }
    if (ack === "error") throw new TransferError("Receiver reported an error");
  } finally {
    signal?.removeEventListener("abort", kill);
    ch.onmessage = null;
    ch.onbufferedamountlow = null;
    ch.onclose = null;
    ch.onerror = null;
    try {
      ch.close();
    } catch {
      /* already closed */
    }
  }
}

export interface ReceiveMeta {
  name: string;
  size: number;
  type: string;
}

export interface ReceiveOptions {
  onMeta?: (meta: ReceiveMeta) => void;
  onProgress?: (receivedBytes: number) => void;
  signal?: AbortSignal;
}

export function receiveFile(
  ch: ChannelLike,
  makeSink: (meta: ReceiveMeta) => Promise<FileSink> | FileSink,
  opts: ReceiveOptions = {}
): Promise<ReceiveMeta> {
  return new Promise<ReceiveMeta>((resolve, reject) => {
    let meta: ReceiveMeta | null = null;
    let sink: FileSink | null = null;
    let received = 0;
    let finished = false;
    let queue: Promise<void> = Promise.resolve();

    const cleanup = () => {
      opts.signal?.removeEventListener("abort", onAbort);
    };
    const fail = (error: unknown) => {
      if (finished) return;
      finished = true;
      cleanup();
      void sink?.abort().catch(() => undefined);
      try {
        ch.send(JSON.stringify({ t: "error" }));
      } catch {
        /* channel may already be gone */
      }
      try {
        ch.close();
      } catch {
        /* already closed */
      }
      reject(error instanceof Error ? error : new TransferError(String(error)));
    };
    const onAbort = () => fail(new TransferCancelled());

    ch.binaryType = "arraybuffer";
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    ch.onclose = () => fail(new TransferError("Connection lost"));
    ch.onerror = () => fail(new TransferError("Connection error"));

    ch.onmessage = (ev) => {
      if (finished) return;
      const data = ev.data;

      if (typeof data === "string") {
        let message: { t?: string; name?: unknown; size?: unknown; type?: unknown };
        try {
          message = JSON.parse(data);
        } catch {
          return fail(new TransferError("Malformed message"));
        }

        if (message.t === "start") {
          if (meta) return fail(new TransferError("Unexpected second header"));
          const { name, size, type } = message;
          if (typeof name !== "string" || typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
            return fail(new TransferError("Invalid file header"));
          }
          meta = { name, size, type: typeof type === "string" ? type : "" };
          const announced = meta;
          opts.onMeta?.(announced);
          queue = queue
            .then(async () => {
              sink = await makeSink(announced);
            })
            .catch(fail);
        } else if (message.t === "end") {
          queue = queue
            .then(async () => {
              if (finished) return;
              if (!meta || !sink || received !== meta.size) {
                throw new TransferError("Transfer ended before all data arrived");
              }
              await sink.close();
              finished = true;
              cleanup();
              try {
                ch.send(JSON.stringify({ t: "done" }));
              } catch {
                /* sender will time out; the file is already saved */
              }
              resolve(meta);
            })
            .catch(fail);
        }
        return;
      }

      if (data instanceof ArrayBuffer) {
        if (!meta) return fail(new TransferError("Data arrived before header"));
        received += data.byteLength;
        if (received > meta.size) return fail(new TransferError("Received more data than announced"));
        opts.onProgress?.(received);
        queue = queue
          .then(() => (finished || !sink ? undefined : sink.write(data)))
          .catch(fail);
      }
    };
  });
}
