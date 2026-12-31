import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  type DescriptionBlock,
  type DescriptionSection,
  splitJobDescription,
} from "../lib/job-description";

// A list longer than this shows its first items and a button for the rest.
const longList = 10;
const shownItems = 8;

const noticesId = "notices";

/** A heading directly followed by another heading has nothing to fold. */
const hasText = (section: DescriptionSection) =>
  section.blocks.length > 0 || section.facts.length > 0;

function PointList({ items, heading }: { items: readonly string[]; heading: string }) {
  const [all, setAll] = useState(items.length <= longList);
  const firstNew = useRef<HTMLLIElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    // The button is gone after a press, so reading goes on from the first item it added.
    if (all && pressed.current) firstNew.current?.focus({ preventScroll: true });
  }, [all]);
  return (
    <>
      <ul>
        {(all ? items : items.slice(0, shownItems)).map((item, index) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: a posting's text never changes order
            key={index}
            {...(index === shownItems ? { ref: firstNew, tabIndex: -1 } : {})}
          >
            {item}
          </li>
        ))}
      </ul>
      {all ? null : (
        <button
          type="button"
          className="link-button"
          aria-label={`Show all ${items.length} points in ${heading}`}
          onClick={() => {
            pressed.current = true;
            setAll(true);
          }}
        >
          Show all {items.length}
        </button>
      )}
    </>
  );
}

function Blocks({ blocks, heading }: { blocks: readonly DescriptionBlock[]; heading: string }) {
  return blocks.map((block, index) =>
    block.type === "list" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: a posting's text never changes order
      <PointList key={index} items={block.items} heading={heading} />
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: a posting's text never changes order
      <p key={index}>{block.text}</p>
    ),
  );
}

function Fold({
  open,
  onToggle,
  summary,
  children,
}: {
  open: boolean;
  onToggle: (open: boolean) => void;
  summary: ReactNode;
  children: ReactNode;
}) {
  return (
    <details
      className="job-description-fold"
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <summary>
        <span>{summary}</span>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </summary>
      <div className="job-description-text">{children}</div>
    </details>
  );
}

/**
 * The posting in the employer's own sections, with the work and the first requirements open.
 */
export function JobDescriptionView({
  description,
  companyName,
}: {
  description: string;
  companyName: string;
}) {
  const { intro, sections, notices } = useMemo(
    () => splitJobDescription(description, companyName),
    [description, companyName],
  );
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => {
    const first = [
      sections.findIndex((section) => section.kind === "duties" && hasText(section)),
      sections.findIndex((section) => section.kind === "needs" && hasText(section)),
    ].filter((index) => index >= 0);
    return new Set((first.length ? first : [sections.findIndex(hasText)]).map(String));
  });
  const toggle = (id: string) => (open: boolean) =>
    setOpenIds((current) => {
      if (current.has(id) === open) return current;
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  const allOpen = sections.every(
    (section, index) => !hasText(section) || openIds.has(String(index)),
  );
  const setAll = () =>
    setOpenIds((current) => {
      const next = new Set(current);
      for (const index of sections.keys()) {
        if (allOpen) next.delete(String(index));
        else next.add(String(index));
      }
      return next;
    });

  return (
    <section className="job-description" aria-labelledby="job-description-heading">
      <div className="job-description-heading">
        <h3 id="job-description-heading">Job description</h3>
        {sections.filter(hasText).length > 1 ? (
          <button type="button" className="link-button" onClick={setAll}>
            {allOpen ? "Close all" : "Open all"}
          </button>
        ) : null}
      </div>
      {intro.length > 0 ? (
        <div className="job-description-text">
          <Blocks blocks={intro} heading="the job description" />
        </div>
      ) : null}
      {sections.map((section, index) =>
        hasText(section) ? (
          <Fold
            // biome-ignore lint/suspicious/noArrayIndexKey: a posting's sections never change order
            key={index}
            open={openIds.has(String(index))}
            onToggle={toggle(String(index))}
            summary={
              <>
                <h4>{section.heading}</h4>
                <span className="job-description-preview" aria-hidden="true">
                  {section.preview}
                </span>
              </>
            }
          >
            {section.facts.length > 0 ? (
              <p className="job-description-facts">{section.facts.join(" · ")}</p>
            ) : null}
            <Blocks blocks={section.blocks} heading={section.heading} />
          </Fold>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: a posting's sections never change order
          <h4 key={index} className="job-description-group">
            {section.heading}
          </h4>
        ),
      )}
      {notices.length > 0 ? (
        <Fold
          open={openIds.has(noticesId)}
          onToggle={toggle(noticesId)}
          summary="Equal opportunity and other notices"
        >
          <Blocks blocks={notices} heading="the notices" />
        </Fold>
      ) : null}
    </section>
  );
}
