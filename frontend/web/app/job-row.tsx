import Link from "next/link";
import type { ReactNode } from "react";
import { fullDate, shortDate } from "../lib/short-date";

/** A row has room for a few places. The open job names every one. */
export function rowLocation(locations: readonly string[]): string {
  return locations.length > 3
    ? `${locations.slice(0, 2).join(" · ")} and ${locations.length - 2} more`
    : locations.join(" · ");
}

/** A date with the word that says what it means. Screen readers get the full date. */
export function RowDate({ label, word, value }: { label: string; word: string; value: string }) {
  return (
    <time dateTime={value}>
      <span className="visually-hidden">
        {label} {fullDate(value)}
      </span>
      <span aria-hidden="true">
        <span className="row-date-word">{word} </span>
        {shortDate(value)}
      </span>
    </time>
  );
}

/** Column names above a job list. Every row says the same in its own words, so readers skip them. */
export function JobColumns({ date }: { date?: string }) {
  return (
    <div className="job-columns" aria-hidden="true">
      <span>Job</span>
      <span>Company</span>
      <span>Department</span>
      <span>Location</span>
      <span>{date}</span>
    </div>
  );
}

/**
 * One job in a list: a table row on a wide screen, two short lines beside an open job or on a phone.
 * With an `href` the whole row opens the job.
 */
export function JobRow({
  title,
  href,
  linkId,
  selected = false,
  company,
  department,
  location,
  date,
  status,
  note,
  action,
}: {
  title: string;
  href?: string | undefined;
  /** Marks the row's link so focus can return to it when its job closes. */
  linkId?: string | undefined;
  selected?: boolean;
  company?: string | undefined;
  department?: string | null | undefined;
  location?: string | undefined;
  /** `label` for screen readers and `word` for the eye; a table column already says it. */
  date?: { label: string; word: string; value: string } | undefined;
  /** What an application is waiting for, or when it was submitted. */
  status?: ReactNode;
  note?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <article className="job-row">
      <h3>
        {href ? (
          <Link href={href} data-job-link={linkId} aria-current={selected ? "true" : undefined}>
            {title}
          </Link>
        ) : (
          title
        )}
      </h3>
      <div className="job-row-meta">
        {company ? <p className="job-row-company">{company}</p> : null}
        {department ? <p className="job-row-department">{department}</p> : null}
        {location ? <p className="job-row-location">{location}</p> : null}
      </div>
      {date ? (
        <small className="job-row-date">
          <RowDate {...date} />
        </small>
      ) : null}
      {status ? <p className="job-row-status">{status}</p> : null}
      {note ? <p className="job-row-note">{note}</p> : null}
      {action ? <div className="job-row-action">{action}</div> : null}
    </article>
  );
}
