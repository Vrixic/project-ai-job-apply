import type { CanonicalJobDetail } from "@ai-job-apply/api-contracts";
import { useId } from "react";
import { useShowAll } from "./use-show-all";

type Skill = NonNullable<CanonicalJobDetail["skills"]>[number];

function Tags({ skills, heading }: { skills: readonly Skill[]; heading?: string }) {
  const { all, firstNew, showAll, shownItems } = useShowAll<HTMLLIElement>(skills.length);
  const headingId = useId();
  return (
    <div className="job-skills-group">
      {heading ? <h4 id={headingId}>{heading}</h4> : null}
      <ul aria-labelledby={heading ? headingId : "job-skills-heading"}>
        {(all ? skills : skills.slice(0, shownItems)).map((skill, index) => (
          <li key={skill.name} {...(index === shownItems ? { ref: firstNew, tabIndex: -1 } : {})}>
            {skill.name}
          </li>
        ))}
      </ul>
      {all ? null : (
        <button
          type="button"
          className="link-button"
          aria-label={`Show all ${skills.length} skills${heading ? `: ${heading.toLowerCase()}` : ""}`}
          onClick={showAll}
        >
          Show all {skills.length}
        </button>
      )}
    </div>
  );
}

/**
 * The skills the posting names (ADR-075). They are in two groups only when the posting itself calls
 * some of them optional. Without skills there is no section: "none" and "not read yet" look the same.
 */
export function JobSkills({ skills }: { skills: CanonicalJobDetail["skills"] }) {
  if (!skills?.length) return null;
  const asked = skills.filter((skill) => skill.level === "asked");
  const preferred = skills.filter((skill) => skill.level === "preferred");
  return (
    <section className="job-description" aria-labelledby="job-skills-heading">
      <div className="job-description-heading">
        <h3 id="job-skills-heading">Skills</h3>
      </div>
      {preferred.length === 0 ? (
        <Tags skills={asked} />
      ) : (
        <>
          {asked.length > 0 ? <Tags skills={asked} heading="Asked for" /> : null}
          <Tags skills={preferred} heading="Nice to have" />
        </>
      )}
    </section>
  );
}
