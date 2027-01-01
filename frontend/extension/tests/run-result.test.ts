// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { afterSubmit, outcomeUnknown, type ResultLine, readNotes } from "../lib/run-result";
import { resultLink, showRunResult } from "../lib/run-result-view";

/** Every kind of note a page run can report, which list it belongs in and words it must carry. */
const NOTES: [string, ResultLine["kind"], string][] = [
  ["review", "left", "Read every page on Review"],
  ["waits:my_information:2", "left", "2 required questions have no answer"],
  ["blocked:my_experience", "left", "The page did not move on"],
  ["manual:website", "left", "did not press the button"],
  ["skipped:self_identify", "check", "Self Identify: not filled by ApplyDash"],
  ["halt:fill:salary", "check", "stopped part-way"],
  ["drafted:2", "check", "AI wrote 2 text answers"],
  ["own_details", "check", "Your name or today's date"],
  ["step_left", "left", "One page ApplyDash could not read"],
  ["history:error", "check", "Work experience and education"],
  ["history:work:added:2", "check", "Work experience|2 jobs added"],
  ["history:work:missed:2:description", "left", "Job 2: description"],
  ["history:work:missed:1:start_date-day", "left", "asks for an exact day"],
  ["history:education:present", "check", "already had entries"],
  ["history:work:undescribed:1", "left", "Job 1: description"],
  ["history:work:unlocated:1", "left", "Job 1: location"],
  ["history:work:section", "left", "did not find this section"],
  ["history:education:add", "left", "could not add another entry"],
  ["assumed:workday.previous_worker", "check", "Worked here before|No"],
  ["assumed:workday.source", "check", "How you heard about us|Other (applydash.ai)"],
  ["assumed:workday.source_job_alert", "check", "How you heard about us|Workday, Job Alert"],
  ["assumed:workday.source_workday", "check", "The list had no Other"],
  ["assumed:workday.phone_code", "check", "Phone country code|From your address"],
  ["other:education.school", "check", "School|Other"],
  ["empty:education.degree", "left", "Degree||Your Profile has no answer"],
  ["near:job.salary_expectation", "check", "Salary|The closest range"],
  ["check:authorization.us_authorized", "left", "names another country"],
  ["check:documents.resume", "check", "Resume: check that it is attached once"],
  ["kept:documents.resume", "check", "Resume: the page kept the file it had"],
  ["several:documents.cover_letter", "left", "more than one file"],
  ["unplaced:documents.cover_letter", "left", "Cover letter: not attached"],
  ["needs:3", "left", "3 required questions still need you"],
];
/** All a line says: what, the answer given, and why. */
const whole = ({ text, answer = "", reason = "" }: ResultLine) => `${text}|${answer}|${reason}`;

describe("what a run left, as lines", () => {
  it.each(NOTES)("says %s as a line of its own under %s", (note, kind, words) => {
    const { lines } = readNotes([note]);
    expect(lines).toHaveLength(1);
    expect(lines[0]?.kind).toBe(kind);
    expect(lines.map(whole).join()).toContain(words);
  });

  it("keeps one line for each note, in order, and says nothing for what it does not know", () => {
    const all = readNotes([...NOTES.map(([note]) => note), "toString:1", "needs:x", 7, null]);
    expect(all.lines.map(({ kind }) => kind)).toEqual(NOTES.map(([, kind]) => kind));
    expect(new Set(all.lines.map(whole)).size).toBe(NOTES.length);
    expect(all.lines.map(whole).join(" ")).not.toMatch(/—|fill:salary|Autofill/u);
    // Where it halted is for support, apart from the lines.
    expect(all.codes).toEqual(["halted at: fill:salary"]);
    expect(all.partly).toBe(true);
    expect(readNotes(undefined)).toEqual({ lines: [], codes: [], partly: false });
  });

  it("puts every line in its list, with its reason a press away and questions as plain text", () => {
    const box = document.createElement("div");
    const lines = readNotes(NOTES.map(([note]) => note)).lines;
    const profile = "https://candidate.example/profile?tab=background";
    const counts = showRunResult(
      box,
      lines,
      [{ label: "<img src=x> Why us?", show: async () => true }],
      profile,
    );
    for (const { kind, text, answer, reason } of lines) {
      const list = box.querySelector(`[data-result-list="${kind}"]`);
      expect(list?.textContent).toContain(answer ? `${text} ${answer}` : text);
      if (reason) expect(list?.querySelector("details")?.textContent).toContain(reason);
    }
    for (const fold of box.querySelectorAll("details")) expect(fold.open).toBe(false);
    expect(box.querySelector("[data-result-question]")?.textContent).toContain("<img src=x>");
    expect(box.querySelector("img")).toBeNull();
    expect([...box.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual([
      `Left for you (${counts.left})`,
      `Check these answers (${counts.check})`,
    ]);
    // Everything but the two lines that say what the list is about, and the one question.
    expect(counts.left + counts.check).toBe(NOTES.length - 2 + 1);
    const links = [...box.querySelectorAll("a")];
    expect(links.map((link) => [link.textContent, link.href, link.target])).toEqual([
      ["Profile, Background", profile, "_blank"],
    ]);
  });

  it("opens ApplyDash in a tab of its own", () => {
    const box = document.createElement("div");
    resultLink(box, "See my applications", "https://candidate.example/jobs?view=applications");
    const link = box.querySelector("a");
    expect(link?.target).toBe("_blank");
    expect(link?.rel).toContain("noopener");
  });

  it("says when ApplyDash cannot see a submission", () => {
    expect(afterSubmit(["manual:website"])).toContain("cannot see on this site");
    expect(afterSubmit([])).toContain("ApplyDash records it");
  });
});

describe("whether an application may have gone out", () => {
  it.each([
    ["the employer confirmed it", { ok: true, outcome: "confirmed", submitPressed: true }, false],
    ["the page was not ready", { ok: false, outcome: "review_required", stage: "x" }, false],
    ["the run never reached submit", { ok: true, result: "failed", submitPressed: false }, false],
    ["the page handed over", { ok: true, result: "challenge_required" }, false],
    ["submit was pressed and not confirmed", { ok: true, submitPressed: true }, true],
    [
      "submit was pressed before a challenge",
      {
        ok: true,
        result: "challenge_required",
        submitPressed: true,
      },
      true,
    ],
    ["the page never answered", { ok: true, result: "unrecognized_response" }, true],
    ["the worker says so", { ok: false, outcome: "unknown", stage: "attempt-recheck" }, true],
    ["a confirmation was not recorded", { ok: false, outcome: "confirmed" }, true],
    ["the answer says nothing", { ok: false }, true],
    ["there is no answer", undefined, true],
  ])("%s", (_name, response, unknown) => {
    expect(outcomeUnknown(response)).toBe(unknown);
  });
});
