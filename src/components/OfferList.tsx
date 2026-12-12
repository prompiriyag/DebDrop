import { Download, X } from "lucide-react";
import { formatBytes } from "../lib/format";
import { fileBadge } from "../lib/display";
import { isRiskyFile, sanitizeFilename } from "../lib/filename";
import type { Member, Offer } from "../lib/room";
import type { PeerInfo, TransferInfo } from "../lib/rtc/peerManager";
import SwapLabel from "./SwapLabel";

interface Props {
  offers: Offer[];
  members: Member[];
  selfUid: string;
  peers: Record<string, PeerInfo>;
  transfers: TransferInfo[];
  localOfferIds: Set<string>;
  onDownload: (offer: Offer) => void;
  onUnshare: (offerId: string) => void;
}

export default function OfferList({ offers, members, selfUid, peers, transfers, localOfferIds, onDownload, onUnshare }: Props) {
  if (offers.length === 0) {
    return <p className="empty">Nothing is shared yet. Files added by anyone in the room appear here.</p>;
  }
  const nameOf = (uid: string) => members.find((m) => m.uid === uid)?.name ?? "Someone";

  return (
    <ul className="files">
      {offers.map((offer) => {
        const mine = offer.ownerUid === selfUid;
        const peer = peers[offer.ownerUid];
        const busy = transfers.some(
          (t) => t.direction === "download" && t.offerId === offer.id && (t.status === "requesting" || t.status === "active")
        );
        const stale = mine && !localOfferIds.has(offer.id);
        // Names come from other devices: strip direction overrides that could disguise ".exe" as ".txt".
        const name = sanitizeFilename(offer.name);
        return (
          <li key={offer.id} className="file">
            <span className="badge" aria-hidden="true">
              {fileBadge(name)}
            </span>
            <div className="file__main">
              <div className="file__name">{name}</div>
              <div className="file__meta">
                {formatBytes(offer.size)} from {mine ? "you" : nameOf(offer.ownerUid)}
              </div>
              {isRiskyFile(name) && !mine && (
                <div className="file__warn">Program or script file. Only open it if you trust the sender.</div>
              )}
            </div>
            <div className="file__actions">
              {mine ? (
                stale ? (
                  <span className="file__meta">Not available after reload</span>
                ) : (
                  <button type="button" className="btn btn--small btn--quiet" onClick={() => onUnshare(offer.id)}>
                    <X />
                    Stop sharing
                  </button>
                )
              ) : peer?.status === "connected" ? (
                <button type="button" className="btn btn--small btn--primary" onClick={() => onDownload(offer)} disabled={busy}>
                  <Download />
                  <SwapLabel labels={["Download", "Downloading"]} show={busy ? "Downloading" : "Download"} />
                </button>
              ) : (
                <span className="file__meta">{peer?.status === "connecting" ? "Connecting" : "Owner unavailable"}</span>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
