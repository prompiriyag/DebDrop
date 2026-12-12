/** Event the home page background listens for to draw a new room's code in its dots. */
export const ROOM_CODE_EVENT = "debdrop:room-code";

export interface RoomCodeDetail {
  /** The room id; it decides the code's pattern, so each room gets its own. */
  seed: string;
  /** Called by the background once the code has formed. */
  done: () => void;
}

/** Longest the page waits for the code before moving on anyway. */
const ROOM_CODE_TIMEOUT_MS = 2000;

/**
 * Asks the background to draw the new room's code and resolves once it has formed.
 * Resolves at once when nothing draws it (no background, or reduced motion).
 */
export function showRoomCode(seed: string): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const detail: RoomCodeDetail = { seed, done };
    // The background calls preventDefault() when it takes the job.
    const taken = !window.dispatchEvent(new CustomEvent(ROOM_CODE_EVENT, { detail, cancelable: true }));
    if (taken) setTimeout(done, ROOM_CODE_TIMEOUT_MS);
    else done();
  });
}
