import { describe, expect, it } from "vitest";
import { diskTarget, type SaveHandle } from "./sinks";

/** A stand-in for a file chosen in the save dialog, recording what was done to it. */
function fakeHandle(existingSize = 0, canRemove = true) {
  const log: string[] = [];
  let size = existingSize;
  const handle: SaveHandle = {
    async createWritable() {
      log.push("open");
      let pending = 0;
      return {
        async write(data: ArrayBuffer) {
          pending += data.byteLength;
        },
        async close() {
          size = pending;
          log.push("close");
        },
        async abort() {
          log.push("abort");
        },
      };
    },
    async getFile() {
      return { size };
    },
    ...(canRemove
      ? {
          async remove() {
            log.push("remove");
          },
        }
      : {}),
  };
  return { handle, log };
}

describe("diskTarget", () => {
  it("does not open the file until the data starts", async () => {
    const { handle, log } = fakeHandle();
    diskTarget(handle);
    expect(log).toEqual([]);
  });

  it("removes the empty file when a download fails before any data", async () => {
    const { handle, log } = fakeHandle();
    await diskTarget(handle).discard();
    expect(log).toEqual(["remove"]);
  });

  it("aborts the write and removes the still-empty file when a download fails part-way", async () => {
    const { handle, log } = fakeHandle();
    const target = diskTarget(handle);
    const sink = await target.open();
    await sink.write(new ArrayBuffer(10));
    await target.discard();
    expect(log).toEqual(["open", "abort", "remove"]);
  });

  it("keeps a file that already had content, chosen to be replaced", async () => {
    const { handle, log } = fakeHandle(5000);
    await diskTarget(handle).discard();
    expect(log).toEqual([]);
  });

  it("leaves a finished download alone", async () => {
    const { handle, log } = fakeHandle();
    const target = diskTarget(handle);
    const sink = await target.open();
    await sink.write(new ArrayBuffer(10));
    await sink.close();
    await target.discard();
    expect(log).toEqual(["open", "close"]);
  });

  it("does nothing more where the browser cannot remove files", async () => {
    const { handle, log } = fakeHandle(0, false);
    await diskTarget(handle).discard();
    expect(log).toEqual([]);
  });
});
