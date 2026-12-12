import { Link, useNavigate, useParams } from "react-router-dom";
import { Loader2 } from "lucide-react";
import RoomView from "../components/RoomView";
import Topbar from "../components/Topbar";
import { useRoomSession, type SessionStatus } from "../hooks/useRoomSession";

const MESSAGES: Record<Exclude<SessionStatus, "ready" | "loading">, { title: string; body: string }> = {
  "not-found": { title: "Room not found", body: "The link may be mistyped, or the room no longer exists." },
  closed: {
    title: "This room is closed to new people",
    body: "Rooms accept new people for 10 minutes, or the host may have locked it. Ask the host to unlock or extend it, or create a new room.",
  },
  banned: { title: "You can't join this room", body: "The host removed this device from the room." },
  full: { title: "This room is full", body: "A room holds up to 8 people. Ask someone to leave, or create a new room." },
  removed: { title: "You were removed from the room", body: "The host removed this device. Files in progress were stopped." },
  ended: { title: "The host closed this room", body: "Files in progress were stopped. Create a new room to keep sharing." },
  error: { title: "Something went wrong", body: "" },
};

export default function Room() {
  const { roomId = "" } = useParams();
  const navigate = useNavigate();
  const session = useRoomSession(roomId);
  const { status, room, uid } = session;

  if (status === "loading" || (status === "ready" && (!room || !uid))) {
    return (
      <div className="shell">
        <Topbar />
        <p className="loading" role="status">
          <Loader2 className="spin" aria-hidden="true" />
          Joining room
        </p>
      </div>
    );
  }

  if (status !== "ready" || !room || !uid) {
    const info = MESSAGES[status as keyof typeof MESSAGES];
    return (
      <div className="shell">
        <Topbar />
        <main className="status-screen">
          <h1>{info.title}</h1>
          <p>{status === "error" ? session.error : info.body}</p>
          <Link to="/" className="btn btn--primary">
            Create a new room
          </Link>
        </main>
      </div>
    );
  }

  const leave = async () => {
    await session.leave();
    navigate("/");
  };

  return <RoomView session={session} room={room} uid={uid} onLeave={leave} />;
}
