/** Messages on the long-lived control channel ("ctl"). */
export type CtlMessage =
  | { t: "request"; id: string; offerId: string }
  | { t: "reject"; id: string; reason: string }
  | { t: "cancel"; id: string };

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function parseCtl(raw: unknown): CtlMessage | null {
  if (typeof raw !== "string") return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  const id = m.id;
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return null;

  switch (m.t) {
    case "request":
      return typeof m.offerId === "string" && ID_PATTERN.test(m.offerId)
        ? { t: "request", id, offerId: m.offerId }
        : null;
    case "reject":
      return { t: "reject", id, reason: typeof m.reason === "string" ? m.reason.slice(0, 200) : "Rejected" };
    case "cancel":
      return { t: "cancel", id };
    default:
      return null;
  }
}

export const XFER_PREFIX = "xfer:";

export function xferLabel(transferId: string): string {
  return `${XFER_PREFIX}${transferId}`;
}

export function parseXferLabel(label: string): string | null {
  if (!label.startsWith(XFER_PREFIX)) return null;
  const id = label.slice(XFER_PREFIX.length);
  return ID_PATTERN.test(id) ? id : null;
}

/** Messages on a per-transfer channel, besides the raw binary chunks. */
export interface XferStart {
  t: "start";
  name: string;
  size: number;
  type: string;
}
