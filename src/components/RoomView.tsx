import { LogOut, X } from "lucide-react";
import ActivityList from "./ActivityList";
import DropZone from "./DropZone";
import InvitePanel from "./InvitePanel";
import MemberList from "./MemberList";
import OfferList from "./OfferList";
import RecaptchaNote from "./RecaptchaNote";
import Topbar from "./Topbar";
import type { useRoomSession } from "../hooks/useRoomSession";
import type { RoomData } from "../lib/room";

export type RoomSession = ReturnType<typeof useRoomSession>;

interface Props {
  session: RoomSession;
  room: RoomData;
  uid: string;
  onLeave: () => void;
}

export default function RoomView({ session, room, uid, onLeave }: Props) {
  return (
    <div className="shell">
      <Topbar>
        {/* For the host, leaving closes the room for everyone, so the button says so. */}
        <button
          type="button"
          className="btn btn--small btn--quiet"
          onClick={onLeave}
          title={session.isHost ? "Ends the room for everyone in it" : undefined}
        >
          <LogOut />
          {session.isHost ? "Close room" : "Leave room"}
        </button>
      </Topbar>

      {session.notice && (
        <div className="banner" role="alert">
          <span>{session.notice}</span>
          <button type="button" onClick={session.dismissNotice} aria-label="Dismiss message">
            <X />
          </button>
        </div>
      )}

      <main className="room">
        <div className="room__main">
          <section className="panel" aria-labelledby="files-title">
            <div className="panel__head">
              <h2 className="panel__title" id="files-title">
                Files
              </h2>
              {session.offers.length > 0 && <span className="panel__meta">{session.offers.length} shared</span>}
            </div>
            <DropZone onFiles={session.addFiles} />
            <OfferList
              offers={session.offers}
              members={session.members}
              selfUid={uid}
              peers={session.peers}
              transfers={session.transfers}
              localOfferIds={session.localOfferIds}
              onDownload={session.download}
              onUnshare={session.unshare}
            />
          </section>
          <ActivityList
            transfers={session.transfers}
            members={session.members}
            savable={session.savable}
            onCancel={session.cancelTransfer}
            onSave={session.saveFile}
          />
        </div>

        <aside className="room__aside">
          <InvitePanel
            room={room}
            isHost={session.isHost}
            onLock={session.hostActions.setLocked}
            onExtend={session.hostActions.extend}
          />
          <MemberList
            members={session.members}
            room={room}
            selfUid={uid}
            isHost={session.isHost}
            peers={session.peers}
            onRetry={session.retryPeer}
            onRemove={session.hostActions.remove}
          />
        </aside>
      </main>
      <RecaptchaNote />
    </div>
  );
}
