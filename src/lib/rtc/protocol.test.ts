import { describe, expect, it } from "vitest";
import { parseCtl, parseXferLabel, xferLabel } from "./protocol";

describe("parseCtl", () => {
  it("accepts well-formed messages", () => {
    expect(parseCtl(JSON.stringify({ t: "request", id: "abc123", offerId: "offer_1" }))).toEqual({
      t: "request",
      id: "abc123",
      offerId: "offer_1",
    });
    expect(parseCtl(JSON.stringify({ t: "cancel", id: "abc123" }))).toEqual({ t: "cancel", id: "abc123" });
    expect(parseCtl(JSON.stringify({ t: "reject", id: "abc123", reason: "Gone" }))).toEqual({
      t: "reject",
      id: "abc123",
      reason: "Gone",
    });
  });

  it("rejects malformed or hostile input", () => {
    expect(parseCtl("not json")).toBeNull();
    expect(parseCtl(42)).toBeNull();
    expect(parseCtl(JSON.stringify({ t: "request", id: "x", offerId: "../etc" }))).toBeNull();
    expect(parseCtl(JSON.stringify({ t: "request", id: "has space", offerId: "o" }))).toBeNull();
    expect(parseCtl(JSON.stringify({ t: "unknown", id: "abc" }))).toBeNull();
    expect(parseCtl(JSON.stringify({ t: "cancel" }))).toBeNull();
  });

  it("limits the length of reject reasons", () => {
    const msg = parseCtl(JSON.stringify({ t: "reject", id: "abc", reason: "x".repeat(1000) }));
    expect(msg?.t === "reject" && msg.reason.length).toBe(200);
  });
});

describe("transfer channel labels", () => {
  it("round-trips ids and ignores other labels", () => {
    expect(parseXferLabel(xferLabel("abc123"))).toBe("abc123");
    expect(parseXferLabel("ctl")).toBeNull();
    expect(parseXferLabel("xfer:bad id")).toBeNull();
  });
});
