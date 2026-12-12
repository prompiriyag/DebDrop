import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { Check, Copy, Lock, LockOpen, Plus, X } from "lucide-react";
import { formatCountdown } from "../lib/format";
import { MAX_EXTRA_MINUTES, acceptsNewMembers, joinDeadline } from "../lib/roomTiming";
import type { RoomData } from "../lib/room";
import { useNow } from "../hooks/useNow";
import SwapLabel from "./SwapLabel";

interface Props {
  room: RoomData;
  isHost: boolean;
  onLock: (locked: boolean) => void;
  onExtend: () => void;
}

export default function InvitePanel({ room, isHost, onLock, onExtend }: Props) {
  const url = `${window.location.origin}/room/${room.id}`;
  const [qr, setQr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const now = useNow();

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(url, { margin: 0, width: 320, errorCorrectionLevel: "M", color: { dark: "#14181d", light: "#ffffff" } })
      .then((data) => active && setQr(data))
      .catch(() => active && setQr(null));
    return () => {
      active = false;
    };
  }, [url]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable; the link field stays selectable */
    }
  };

  const open = acceptsNewMembers(room, now);
  const deadline = joinDeadline(room.createdAtMs, room.extraMinutes);
  const remaining = Math.max(0, deadline - now);
  const share = Math.min(1, remaining / (deadline - room.createdAtMs));

  let title: string;
  let detail: string | null = null;
  if (room.locked) {
    title = "Room locked";
    detail = "No one new can join.";
  } else if (open) {
    title = "Room open";
  } else {
    title = "Room closed";
    detail = "No one new can join. Everyone here can keep sharing.";
  }

  return (
    <section className="panel panel--invite" aria-labelledby="invite-title">
      <div className="panel__head">
        <h2 className="panel__title" id="invite-title">
          Invite
        </h2>
      </div>
      <div className="invite">
        <button
          type="button"
          className="invite__qr"
          onClick={() => dialogRef.current?.showModal()}
          aria-label="Show the QR code larger"
          disabled={!qr}
        >
          {qr && <img src={qr} alt="" />}
        </button>
        <dialog
          ref={dialogRef}
          className="qr-view"
          aria-label="Room QR code"
          onClick={() => dialogRef.current?.close()}
        >
          <button type="button" className="qr-view__close" aria-label="Close">
            <X />
          </button>
          <div className="qr-view__card">
            {qr && <img src={qr} alt="QR code for the room link" />}
          </div>
          <p className="qr-view__hint">Scan with a phone camera to join. Tap anywhere to close.</p>
        </dialog>
        <div className="invite__state">
          <p className={`invite__title${open && !room.locked ? " invite__title--open" : ""}`} role="status">
            {title}
          </p>
          {open && !room.locked ? (
            <>
              <p className="invite__time">{formatCountdown(remaining)}</p>
              <div className="meter" aria-hidden="true">
                <span style={{ width: `${share * 100}%` }} />
              </div>
              <p className="invite__detail">left to join</p>
            </>
          ) : (
            <p className="invite__detail">{detail}</p>
          )}
        </div>
        <div className="link-row">
          <input readOnly value={url} aria-label="Room link" onFocus={(e) => e.currentTarget.select()} />
          <button type="button" className="btn btn--quiet" onClick={copy} aria-label="Copy room link">
            {copied ? <Check className="pop" /> : <Copy />}
            <SwapLabel labels={["Copy", "Copied"]} show={copied ? "Copied" : "Copy"} />
          </button>
        </div>
        {isHost && (
          <div className="invite__actions">
            <button type="button" className="btn btn--small btn--quiet" onClick={() => onLock(!room.locked)}>
              {room.locked ? <LockOpen /> : <Lock />}
              <SwapLabel labels={["Lock room", "Unlock room"]} show={room.locked ? "Unlock room" : "Lock room"} />
            </button>
            <button
              type="button"
              className="btn btn--small btn--quiet"
              onClick={onExtend}
              disabled={room.extraMinutes >= MAX_EXTRA_MINUTES}
            >
              <Plus />
              Add 10 minutes
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
