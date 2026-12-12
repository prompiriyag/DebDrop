export const BASE_MINUTES = 10;
export const EXTEND_STEP_MINUTES = 10;
export const MAX_EXTRA_MINUTES = 50;
export const MAX_MEMBERS = 8;
/** After this, a room takes no new files or connections (firestore.rules: roomActive). */
export const ACTIVE_MINUTES = 70;
export const SLOT_IDS = Array.from({ length: MAX_MEMBERS }, (_, i) => `m${i}`);

/** When the room stops accepting new members, in epoch milliseconds. */
export function joinDeadline(createdAtMs: number, extraMinutes: number): number {
  return createdAtMs + (BASE_MINUTES + extraMinutes) * 60_000;
}

export function acceptsNewMembers(
  room: { createdAtMs: number; extraMinutes: number; locked: boolean },
  nowMs: number
): boolean {
  return !room.locked && nowMs < joinDeadline(room.createdAtMs, room.extraMinutes);
}

/** Whether the room still takes new files and connections. */
export function isActive(createdAtMs: number, nowMs: number): boolean {
  return nowMs < createdAtMs + ACTIVE_MINUTES * 60_000;
}

export function nextExtraMinutes(current: number): number {
  return Math.min(MAX_EXTRA_MINUTES, current + EXTEND_STEP_MINUTES);
}
