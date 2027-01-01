"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useRef } from "react";
import { MaterialReadyBar } from "../material-ready-bar";
import { useInboxUnread } from "../use-inbox-unread";

const applicationsUiEnabled = process.env.NEXT_PUBLIC_APPLICATIONS_UI === "enabled";

const navItems = [
  { href: "/jobs", label: "Jobs" },
  { href: "/resume", label: "Resume" },
  { href: "/profile", label: "Profile" },
  { href: "/settings", label: "Settings" },
] as const;

/** The page's main heading, for the pages the dock leads to. Any other page brings its own. */
const pageHeadings: Readonly<Record<string, string>> = {
  ...Object.fromEntries(navItems.map((item) => [item.href, item.label])),
  "/inbox": "Inbox",
};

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
  // The count appears once it is known; the link itself never comes and goes.
  const items = [
    navItems[0],
    { href: "/inbox", label: unread ? `Inbox (${unread})` : "Inbox" },
    ...navItems.slice(1),
  ];
  const content = useRef<HTMLElement>(null);
  const heading = pageHeadings[pathname];
  return (
    <div className="app-shell">
      {/* biome-ignore lint/a11y/useValidAnchor: it is a link within the page and still works as one without script. */}
      <a
        className="skip-link"
        href="#content"
        onClick={(event) => {
          // Following the link would add a history entry the router does not know, and Back would
          // then change the address without changing the page.
          event.preventDefault();
          content.current?.focus();
        }}
      >
        Skip to the content
      </a>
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
      <main id="content" className="dashboard-content" tabIndex={-1} ref={content}>
        {/* Every page already shows where it is in the dock, so its name is for screen readers. */}
        {heading ? <h1 className="visually-hidden">{heading}</h1> : null}
        {children}
      </main>
      {applicationsUiEnabled ? (
        <MaterialReadyBar onDismissed={() => content.current?.focus()} />
      ) : null}
    </div>
  );
}
