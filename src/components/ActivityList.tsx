import { ArrowDownToLine, ArrowUpFromLine, Ban, Check, Save, TriangleAlert } from "lucide-react";
import { formatBytes, formatSpeed } from "../lib/format";
import { isIOS } from "../lib/platform";
import type { Member } from "../lib/room";
import type { TransferInfo } from "../lib/rtc/peerManager";

interface Props {
  transfers: TransferInfo[];
  members: Member[];
  /** Downloads held in memory that can still be saved. */
  savable: Set<string>;
  onCancel: (id: string) => void;
  onSave: (id: string) => void;
}

function describe(t: TransferInfo, now: number): string {
  switch (t.status) {
    case "requesting":
      return "Waiting for the other device";
    case "active": {
      const seconds = Math.max((now - t.startedAt) / 1000, 0.5);
      return `${formatBytes(t.transferred)} of ${formatBytes(t.size)} at ${formatSpeed(t.transferred / seconds)}`;
    }
    case "done":
      return `${formatBytes(t.size)} complete`;
    case "cancelled":
      return "Cancelled";
    case "error":
      return t.error ?? "Failed";
  }
}

function StatusIcon({ t }: { t: TransferInfo }) {
  if (t.status === "done") return <Check className="pop" />;
  if (t.status === "error") return <TriangleAlert />;
  if (t.status === "cancelled") return <Ban />;
  return t.direction === "download" ? <ArrowDownToLine /> : <ArrowUpFromLine />;
}

export default function ActivityList({ transfers, members, savable, onCancel, onSave }: Props) {
  if (transfers.length === 0) return null;
  const nameOf = (uid: string) => members.find((m) => m.uid === uid)?.name ?? "someone";
  const now = Date.now();
  // iPhone saves only from a tap; elsewhere the download starts by itself and Save is a fallback.
  const saveHint = isIOS() ? "Tap Save to keep it." : "If it did not download, tap Save.";

  return (
    <section className="panel" aria-labelledby="activity-title">
      <div className="panel__head">
        <h2 className="panel__title" id="activity-title">
          Transfers
        </h2>
      </div>
      <ul className="files">
        {transfers.map((t) => {
          const live = t.status === "active" || t.status === "requesting";
          const canSave = t.direction === "download" && t.status === "done" && savable.has(t.id);
          const percent = t.size > 0 ? Math.min(100, (t.transferred / t.size) * 100) : 0;
          return (
            <li key={t.id} className="file">
              <span className={`badge badge--${t.status}`} aria-hidden="true">
                <StatusIcon t={t} />
              </span>
              <div className="file__main">
                <div className="file__name">{t.name}</div>
                <div className={`file__meta${t.status === "error" ? " transfer__state--error" : ""}`}>
                  {t.direction === "download" ? "From" : "To"} {nameOf(t.peerUid)}. {describe(t, now)}
                  {canSave && ` ${saveHint}`}
                </div>
                {live && (
                  <div
                    className={`progress${t.status === "requesting" ? " progress--wait" : ""}`}
                    role="progressbar"
                    aria-label={`${t.name} progress`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(percent)}
                  >
                    <span style={t.status === "requesting" ? undefined : { width: `${percent}%` }} />
                  </div>
                )}
              </div>
              {live && (
                <div className="file__actions">
                  <button type="button" className="btn btn--small btn--quiet" onClick={() => onCancel(t.id)}>
                    Cancel
                  </button>
                </div>
              )}
              {canSave && (
                <div className="file__actions">
                  <button type="button" className="btn btn--small btn--primary" onClick={() => onSave(t.id)}>
                    <Save />
                    Save
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
