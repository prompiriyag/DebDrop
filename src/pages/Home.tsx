import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Clock, Loader2, Lock, Plus, UserX } from "lucide-react";
import SignalField from "../components/SignalField";
import { showRoomCode } from "../lib/roomCode";
import Topbar from "../components/Topbar";
import SwapLabel from "../components/SwapLabel";
import RecaptchaNote from "../components/RecaptchaNote";

const STEPS = [
  { title: "Create a room", body: "You get a link and a QR code straight away." },
  { title: "Invite people", body: "Anyone with the link can join for the next 10 minutes. No accounts." },
  { title: "Share and download", body: "Add files. Each person chooses what to download, and it goes straight from your device to theirs." },
];

const FACTS = [
  {
    icon: Lock,
    title: "Direct and encrypted",
    body: "Files move over an encrypted connection between the devices. They never pass through a server.",
  },
  {
    icon: UserX,
    title: "No accounts",
    body: "Anyone with the link can join, and nothing is downloaded unless the receiver asks for it.",
  },
  {
    icon: Clock,
    title: "Temporary rooms",
    body: "A room accepts new people for 10 minutes. The host can extend it up to one hour.",
  },
];

export default function Home() {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copyRef = useRef<HTMLDivElement>(null);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const { createRoom } = await import("../lib/room");
      const id = await createRoom();
      // The room exists: the headline steps aside and the room's code forms in the field, then the room opens.
      setLeaving(true);
      await showRoomCode(id);
      navigate(`/room/${id}`);
    } catch (e) {
      const code = (e as { code?: string }).code;
      setError(
        code === "room-cooldown"
          ? "You just created a room. Wait a few seconds before creating another."
          : code === "auth/operation-not-allowed" || code === "auth/admin-restricted-operation"
            ? "Anonymous sign-in is not enabled for this Firebase project."
            : "Could not create a room. Check your connection and try again."
      );
      setBusy(false);
    }
  };

  return (
    <>
      <div className="stage">
        <SignalField quietRef={copyRef} />
        <div className="shell stage__inner">
          <Topbar />
          <section className="hero">
            <div className={`hero__copy${leaving ? " hero__copy--leaving" : ""}`} ref={copyRef}>
              <h1 className="hero__title">Send files directly between devices.</h1>
              <p className="hero__lead">
                Open a room, share the link or QR code, and files travel from one browser to another. Nothing is uploaded
                or stored.
              </p>
              <div className="hero__actions">
                <button type="button" className="btn btn--primary btn--large" onClick={create} disabled={busy}>
                  {busy ? <Loader2 className="spin" /> : <Plus />}
                  <SwapLabel labels={["Create room", "Creating room"]} show={busy ? "Creating room" : "Create room"} />
                </button>
                <p className="hero__hint">Free, no account. Up to 8 people in a room.</p>
                {error && (
                  <p className="error-text" role="alert">
                    {error}
                  </p>
                )}
              </div>
            </div>
          </section>
        </div>
      </div>

      <main className="shell home">
        <section className="section" aria-labelledby="steps-title">
          <h2 className="section__title" id="steps-title">
            How it works
          </h2>
          <ol className="steps">
            {STEPS.map((step, i) => (
              <li key={step.title} className="step">
                <span className="step__number" aria-hidden="true">
                  {i + 1}
                </span>
                <h3 className="step__title">{step.title}</h3>
                <p className="step__body">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="section" aria-labelledby="facts-title">
          <h2 className="section__title" id="facts-title">
            Built for quick, private transfers
          </h2>
          <ul className="facts">
            {FACTS.map(({ icon: Icon, title, body }) => (
              <li key={title} className="fact">
                <Icon className="fact__icon" aria-hidden="true" />
                <h3 className="fact__title">{title}</h3>
                <p className="fact__body">{body}</p>
              </li>
            ))}
          </ul>
          <p className="home__note">
            Both devices must keep the page open until the transfer finishes. On some mobile and company networks a direct
            connection is not possible.
          </p>
        </section>
        <RecaptchaNote />
      </main>
    </>
  );
}
