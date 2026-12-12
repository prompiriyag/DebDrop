import type { FileSink } from "./rtc/transfer";

/** Above this size the in-memory fallback is unreliable on most devices. */
export const MAX_MEMORY_BYTES = 1024 * 1024 * 1024;

interface Writable {
  write: (data: ArrayBuffer) => Promise<void>;
  close: () => Promise<void>;
  abort: () => Promise<void>;
}

/** The parts of a FileSystemFileHandle used here. `remove` exists only in newer Chrome and Edge. */
export interface SaveHandle {
  createWritable: () => Promise<Writable>;
  getFile: () => Promise<{ size: number }>;
  remove?: () => Promise<void>;
}

interface SaveFilePickerWindow {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<SaveHandle>;
}

export function supportsDirectSave(): boolean {
  return typeof window !== "undefined" && typeof (window as SaveFilePickerWindow).showSaveFilePicker === "function";
}

/** Where a download will be saved on disk, chosen before any data arrives. */
export interface DiskTarget {
  /** Open the file for writing. Call when the data starts, not before. */
  open(): Promise<FileSink>;
  /**
   * The download did not finish: stop writing, and remove the file if it is still empty (the save
   * dialog may have created it). A file that already had content, chosen to be replaced, is kept.
   */
  discard(): Promise<void>;
}

/**
 * Show the save dialog. Must be called from a click. Rejects with AbortError if the person cancels.
 *
 * The file is not opened for writing yet. Chrome writes to a temporary "<name>.crswap" file and
 * swaps it in only when writing finishes, so a file opened for a download that then failed before
 * any data came (the sender said no, did not answer, or the connection dropped) left that
 * temporary file behind on the person's disk.
 */
export async function pickSaveTarget(suggestedName: string): Promise<DiskTarget> {
  const picker = (window as SaveFilePickerWindow).showSaveFilePicker;
  if (!picker) throw new Error("Direct save is not supported in this browser");
  return diskTarget(await picker.call(window, { suggestedName }));
}

/** Exported for tests. */
export function diskTarget(handle: SaveHandle): DiskTarget {
  let writable: Writable | null = null;
  let finished = false;
  return {
    async open() {
      writable = await handle.createWritable();
      const w = writable;
      return {
        write: (chunk) => w.write(chunk),
        close: async () => {
          await w.close();
          finished = true;
        },
        abort: () => w.abort().catch(() => undefined),
      };
    },
    async discard() {
      if (finished) return;
      await writable?.abort().catch(() => undefined);
      writable = null;
      try {
        if (handle.remove && (await handle.getFile()).size === 0) await handle.remove();
      } catch {
        /* nothing to tidy, or this browser cannot remove files */
      }
    },
  };
}

export function createMemorySink(name: string, type: string, onComplete: (blob: Blob, name: string) => void): FileSink {
  let chunks: ArrayBuffer[] = [];
  return {
    async write(chunk) {
      chunks.push(chunk);
    },
    async close() {
      const blob = new Blob(chunks, { type: type || "application/octet-stream" });
      chunks = [];
      onComplete(blob, name);
    },
    async abort() {
      chunks = [];
    },
  };
}

/**
 * Save a received file from a click. On iPhone and iPad this opens the share sheet, which offers
 * Save Image (to Photos) and Save to Files; a plain download would only ever go to Files.
 * Must run directly in the click handler: share sheets and downloads need the person's tap.
 */
export async function saveReceived(blob: Blob, name: string, preferShare: boolean): Promise<void> {
  if (preferShare && typeof navigator.canShare === "function") {
    const file = new File([blob], name, { type: blob.type || "application/octet-stream" });
    if (navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (e) {
        // Closing the share sheet is a choice, not a failure.
        if ((e as Error).name === "AbortError") return;
      }
    }
  }
  saveBlob(blob, name);
}

export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
