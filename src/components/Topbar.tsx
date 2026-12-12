import type { ReactNode } from "react";
import { Link } from "react-router-dom";

export default function Topbar({ children }: { children?: ReactNode }) {
  return (
    <header className="topbar">
      <Link to="/" className="wordmark">
        <svg className="wordmark__mark" viewBox="0 0 28 16" aria-hidden="true">
          <path d="M9 8h10" />
          <circle cx="6" cy="8" r="4.25" className="wordmark__fill" />
          <circle cx="22" cy="8" r="4.25" />
        </svg>
        DebDrop
      </Link>
      {children}
    </header>
  );
}
