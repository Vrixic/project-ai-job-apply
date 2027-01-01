// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { afterSubmit, outcomeUnknown, type ResultLine, readNotes } from "../lib/run-result";
import { resultLink, showRunResult } from "../lib/run-result-view";

/** Every kind of note a page run can report, which list it belongs in and words it must carry. */
const NOTES: [string, ResultLine["kind"], string][] = [
  ["review", "left", "stopped on Review"],
  ["waits:my_information:2", "left", "2 required questions have no answer"],
  ["blocked:my_experience", "left", "the page did not move on"],
  ["manual:website", "left", "did not press its button"],
  ["skipped:self_identify", "check", "Self Identify was not filled"],
  ["halt:fill:salary", "check", "stopped part-way"],
  ["drafted:2", "check", "AI wrote 2 text answers"],
  ["own_details", "check", "Your name or today's date"],
  ["step_left", "left", "One page could not be read"],
  ["history:error", "check", "while adding your work history"],
  ["history:work:added:2", "check", "added 2 jobs to Work Experience"],
  ["history:work:missed:2:description", "left", "left Role Description for you"],
  ["history:education:present", "check", "already had entries"],
  ["history:work:undescribed:1", "left", "no Role Description"],
  ["history:work:unlocated:1", "left", "no Location"],
  ["history:work:section", "left", "did not find the Work Experience section"],
  ["history:education:add", "left", "could not add another entry"],
  ["assumed:workday.previous_worker", "check", "answered No to having worked"],
  ["assumed:workday.source", "check", "Other (applydash.ai)"],
  ["assumed:workday.source_job_alert", "check", "Workday, Job Alert"],
  ["assumed:workday.source_workday", "check", "The list had no Other"],
  ["assumed:workday.phone_code", "check", "phone country code"],
  ["other:education.school", "check", "School was not in the board's list"],
  ["empty:education.degree", "left", "Degree has no saved value"],
  ["near:job.salary_expectation", "check", "the closest one was chosen"],
  ["check:authorization.us_authorized", "left", "names another country"],
  ["check:documents.resume", "check", "could not confirm your resume"],
  ["kept:documents.resume", "check", "already had a file where your resume goes"],
  ["several:documents.cover_letter", "left", "more than one file"],
  ["unplaced:documents.cover_letter", "left", "Your cover letter was not attached"],
  ["needs:3", "left", "3 required questions still need you"],
];

describe("what a run left, as lines", () => {
  it.each(NOTES)("says %s as a line of its own under %s", (note, kind, words) => {
    const { lines } = readNotes([note]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ kind, text: expect.stringContaining(words) });
  });

  it("keeps one line for each note, in order, and says nothing for what it does not know", () => {
    const all = readNotes([...NOTES.map(([note]) => note), "toString:1", "needs:x", 7, null]);
    expect(all.lines.map(({ kind }) => kind)).toEqual(NOTES.map(([, kind]) => kind));
    expect(new Set(all.lines.map(({ text }) => text)).size).toBe(NOTES.length);
    expect(all.lines.map(({ text }) => text).join(" ")).not.toMatch(/—|fill:salary/u);
    // Where it halted is for support, apart from the lines.
    expect(all.codes).toEqual(["halted at: fill:salary"]);
    expect(all.partly).toBe(true);
    expect(readNotes(undefined)).toEqual({ lines: [], codes: [], partly: false });
  });

  it("puts every line in its list, with the page's own questions pressable and as plain text", () => {
    const box = document.createElement("div");
    const lines = readNotes(NOTES.map(([note]) => note)).lines;
    showRunResult(box, lines, [{ label: "<img src=x> Why us?", show: async () => true }]);
    for (const { kind, text } of lines)
      expect(box.querySelector(`[data-result-list="${kind}"]`)?.textContent).toContain(text);
    expect(box.querySelector("[data-result-question]")?.textContent).toContain("<img src=x>");
    expect(box.querySelector("img")).toBeNull();
    expect([...box.querySelectorAll("h3")].map((heading) => heading.textContent)).toEqual([
      "Left for you",
      "Please check",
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
