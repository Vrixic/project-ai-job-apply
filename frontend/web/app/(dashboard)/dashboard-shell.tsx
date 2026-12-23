"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { CandidateNameProvider } from "../candidate-name-context";
import { useInboxUnread } from "../use-inbox-unread";

const navItems = [
  { href: "/jobs", label: "Jobs" },
  { href: "/resume", label: "Resume" },
  { href: "/profile", label: "Profile" },
  { href: "/settings", label: "Settings" },
] as const;

const navIcons: Record<string, ReactNode> = {
  "/jobs": <path d="M3 8h18v11H3zM9 8V5h6v3M3 13h18" />,
  "/inbox": <path d="M4 4h16v16H4zM4 14h5l1 2h4l1-2h5" />,
  "/resume": <path d="M6 3h8l4 4v14H6zM9 12h6M9 16h6" />,
  "/profile": (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1-5 4-7 8-7s7 2 8 7" />
    </>
  ),
  "/settings": (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </>
  ),
};

export function DashboardShell({
  brandName,
  displayName,
  children,
}: {
  brandName: string;
  displayName?: string | undefined;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const unread = useInboxUnread(true);
  // The inbox link appears only when the platform serves an inbox.
  const items =
    unread === undefined
      ? navItems
      : [
          navItems[0],
          { href: "/inbox", label: unread > 0 ? `Inbox (${unread})` : "Inbox" },
          ...navItems.slice(1),
        ];
  return (
    <div className="app-shell">
      <header className="app-topbar">
        <p className="app-topbar-brand">{brandName}</p>
        {displayName && <span className="app-topbar-user">{displayName}</span>}
      </header>
      {/* The floating dock: fixed at the bottom of the window on every screen size. */}
      <nav aria-label="Sections" className="dashboard-nav">
        {items.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="dashboard-nav-item"
            aria-current={pathname === item.href ? "page" : undefined}
          >
            <svg className="dashboard-nav-icon" viewBox="0 0 24 24" aria-hidden="true">
              {navIcons[item.href]}
            </svg>
            {item.label}
          </Link>
        ))}
      </nav>
      <div className="dashboard-content">
        <CandidateNameProvider value={displayName}>{children}</CandidateNameProvider>
      </div>
    </div>
  );
}
