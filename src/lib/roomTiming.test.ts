import { describe, expect, it } from "vitest";
import { acceptsNewMembers, joinDeadline, nextExtraMinutes, SLOT_IDS } from "./roomTiming";

const MIN = 60_000;

describe("room timing", () => {
  const base = { createdAtMs: 1_000_000, extraMinutes: 0, locked: false };

  it("accepts members during the first ten minutes only", () => {
    expect(acceptsNewMembers(base, base.createdAtMs + 9 * MIN)).toBe(true);
    expect(acceptsNewMembers(base, base.createdAtMs + 10 * MIN)).toBe(false);
  });

  it("honours extensions and locking", () => {
    const extended = { ...base, extraMinutes: 20 };
    expect(joinDeadline(extended.createdAtMs, extended.extraMinutes)).toBe(base.createdAtMs + 30 * MIN);
    expect(acceptsNewMembers(extended, base.createdAtMs + 25 * MIN)).toBe(true);
    expect(acceptsNewMembers({ ...base, locked: true }, base.createdAtMs)).toBe(false);
  });

  it("caps extensions at fifty extra minutes", () => {
    expect(nextExtraMinutes(0)).toBe(10);
    expect(nextExtraMinutes(45)).toBe(50);
    expect(nextExtraMinutes(50)).toBe(50);
  });

  it("defines eight member slots", () => {
    expect(SLOT_IDS).toEqual(["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7"]);
  });
});
