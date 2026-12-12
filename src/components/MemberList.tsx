import { UserX } from "lucide-react";
import { MAX_MEMBERS } from "../lib/roomTiming";
import type { Member, RoomData } from "../lib/room";
import type { ConnectionKind, PeerInfo } from "../lib/rtc/peerManager";

const KIND_LABEL: Record<ConnectionKind, string> = {
  local: "Connected, same network",
  stun: "Connected, direct",
  relay: "Connected, relayed",
  unknown: "Connected",
};

interface Props {
  members: Member[];
  room: RoomData;
  selfUid: string;
  isHost: boolean;
  peers: Record<string, PeerInfo>;
  onRetry: (uid: string) => void;
  onRemove: (member: Member) => void;
}

export default function MemberList({ members, room, selfUid, isHost, peers, onRetry, onRemove }: Props) {
  const ordered = [...members].sort((a, b) => (a.uid === selfUid ? -1 : b.uid === selfUid ? 1 : 0));

  return (
    <section className="panel panel--people" aria-labelledby="people-title">
      <div className="panel__head">
        <h2 className="panel__title" id="people-title">
          People
        </h2>
        <span className="panel__meta">
          {members.length} of {MAX_MEMBERS}
        </span>
      </div>
      <ul>
        {ordered.map((m) => {
          const self = m.uid === selfUid;
          const peer = peers[m.uid];
          let dot = "dot";
          let label = "Waiting to connect";
          if (self) {
            label = "This device";
          } else if (peer?.status === "connected") {
            dot = "dot dot--ok";
            label = KIND_LABEL[peer.kind];
          } else if (peer?.status === "connecting") {
            dot = "dot dot--wait";
            label = "Connecting";
          } else if (peer?.status === "failed" || peer?.status === "closed") {
            dot = "dot dot--bad";
            label = "Not responding";
          }
          return (
            <li key={m.slot} className="member">
              <div className="member__main">
                <div className="member__name">
                  <span className="member__label">{m.name}</span>
                  {self && <span className="tag">You</span>}
                  {m.uid === room.hostUid && <span className="tag">Host</span>}
                </div>
                <div className="member__sub">
                  <span className={dot} aria-hidden="true" />
                  {label}
                </div>
              </div>
              <div className="member__actions">
                {!self && (peer?.status === "failed" || peer?.status === "closed") && (
                  <button type="button" className="btn btn--small btn--quiet" onClick={() => onRetry(m.uid)}>
                    Retry
                  </button>
                )}
                {isHost && !self && (
                  <button
                    type="button"
                    className="btn btn--small btn--quiet btn--icon"
                    onClick={() => onRemove(m)}
                    aria-label={`Remove ${m.name}`}
                    title={`Remove ${m.name}`}
                  >
                    <UserX />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
