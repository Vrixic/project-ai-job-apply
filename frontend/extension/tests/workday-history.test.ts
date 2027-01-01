// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  fillWorkdayHistory,
  NEAR,
  workdayHistoryEntries,
  workdayPanels,
} from "../lib/workday/history";

// SYNTHETIC page, not provider evidence. The section, panel, Add button and date boxes follow the
// names and shapes in Workday's public apply-flow script (ADR-063 amendment 2026-12-14): a section
// is a group labelled "<name>-section" with its "add-button" under its panels; a panel is a group
// labelled "<name> <n>-panel"; a month or year box is a "dateSectionMonth-input" or
// "dateSectionYear-input" spin box. Values are synthetic.

const text = (origin: string, name: string, label: string) =>
  `<div data-automation-id="formField-${name}"><label for="${origin}--${name}">${label}</label><input type="text" id="${origin}--${name}"></div>`;
const date = (origin: string, name: string, label: string, month = true) =>
  `<div data-automation-id="formField-${name}"><label>${label}</label><div data-automation-id="dateInputWrapper">${
    month ? `<input type="text" role="spinbutton" data-automation-id="dateSectionMonth-input">` : ""
  }<input type="text" role="spinbutton" data-automation-id="dateSectionYear-input"></div></div>`;
const degree = (origin: string) =>
  `<div data-automation-id="formField-degree"><label>Degree</label><button type="button" id="${origin}--degree" aria-haspopup="listbox" value="">Select One</button></div>`;

const panel = (kind: "work" | "education", n: number) => {
  const name = kind === "work" ? "Work Experience" : "Education";
  const origin = `${kind === "work" ? "workExperience" : "education"}-${n + 40}`;
  const id = `${name} ${n}-panel`.replace(/ /g, "-");
  const questions =
    kind === "work"
      ? [
          text(origin, "jobTitle", "Job Title"),
          text(origin, "companyName", "Company"),
          text(origin, "location", "Location"),
          `<div data-automation-id="formField-currentlyWorkHere"><input type="checkbox" id="${origin}--currentlyWorkHere"><label for="${origin}--currentlyWorkHere">I currently work here</label></div>`,
          date(origin, "startDate", "From"),
          date(origin, "endDate", "To"),
          `<div data-automation-id="formField-roleDescription"><label for="${origin}--roleDescription">Role Description</label><textarea id="${origin}--roleDescription"></textarea></div>`,
        ]
      : [
          text(origin, "schoolName", "School or University"),
          degree(origin),
          date(origin, "firstYearAttended", "From", false),
          date(origin, "lastYearAttended", "To (Actual or Expected)", false),
        ];
  return `<div role="group" aria-labelledby="${id}"><h4 id="${id}">${name} ${n}</h4><button type="button">Delete</button>${questions.join("")}</div>`;
};

const section = (kind: "work" | "education", panels: string[] = []) => {
  const name = kind === "work" ? "Work Experience" : "Education";
  const id = `${name}-section`.replace(/ /g, "-");
  return `<div role="group" aria-labelledby="${id}" data-kind="${kind}"><h3 id="${id}">${name}</h3>${panels.join("")}<div><button type="button" data-automation-id="add-button">${panels.length ? "Add Another" : "Add"}</button></div></div>`;
};

/** Mounts the step and makes Add render a new panel a moment later, as the page does. */
function mount(body: string, degrees: string[] = []) {
  document.body.innerHTML = `<div data-automation-id="applyFlowMyExpPage">${body}</div>`;
  const root = document.body.firstElementChild as Element;
  for (const group of Array.from(root.querySelectorAll<HTMLElement>("[data-kind]"))) {
    const kind = group.dataset.kind as "work" | "education";
    const add = group.querySelector<HTMLButtonElement>('[data-automation-id="add-button"]');
    add?.addEventListener("click", () => {
      setTimeout(() => {
        add.parentElement?.insertAdjacentHTML(
          "beforebegin",
          panel(kind, workdayPanels(group).length + 1),
        );
        wireDegrees(group, degrees);
      }, 20);
    });
  }
  wireDegrees(root, degrees);
  return root;
}

function wireDegrees(scope: Element, degrees: string[]) {
  for (const button of Array.from(
    scope.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]'),
  )) {
    if (button.dataset.wired) continue;
    button.dataset.wired = "1";
    button.addEventListener("click", () => {
      const list = document.createElement("ul");
      list.id = `list-${button.id}`;
      list.setAttribute("role", "listbox");
      for (const label of degrees) {
        const item = document.createElement("li");
        item.setAttribute("role", "option");
        item.textContent = label;
        item.addEventListener("click", () => {
          button.setAttribute("value", label.toLowerCase());
          button.textContent = label;
          button.removeAttribute("aria-expanded");
          list.remove();
        });
        list.append(item);
      }
      list.addEventListener("keydown", () => {
        button.removeAttribute("aria-expanded");
        list.remove();
      });
      document.body.append(list);
      button.setAttribute("aria-controls", list.id);
      button.setAttribute("aria-expanded", "true");
    });
  }
}

const hooks = () => ({
  current: () => true,
  wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  revalidate: async () => undefined,
});

const approved = (fieldKey: string, value: string) => ({
  fieldKey,
  value,
  needsUserAction: false,
});

const PACKET = [
  approved("history.work.1.title", "Platform Engineer"),
  approved("history.work.1.company", "Example Labs"),
  approved("history.work.1.start_date", "2021-03-01"),
  approved("history.work.2.title", "Intern"),
  approved("history.work.2.company", "Sample Co"),
  approved("history.work.2.location", "Remote"),
  approved("history.work.2.start_date", "2019-06-01"),
  approved("history.work.2.end_date", "2019-09-01"),
  approved("history.education.1.school", "Test University"),
  approved("history.education.1.degree", "Bachelor's Degree"),
  approved("history.education.1.start_date", "2015-09-01"),
  approved("history.education.1.end_date", "2019-05-01"),
  approved("contact.email", "someone@example.invalid"),
];

const box = (origin: string, name: string) =>
  (document.getElementById(`${origin}--${name}`) as HTMLInputElement).value;
const dateParts = (origin: string, name: string) => {
  const entry = document
    .getElementById(`${origin}--jobTitle`)
    ?.closest('[role="group"]')
    ?.querySelector(`[data-automation-id="formField-${name}"]`);
  return Array.from(entry?.querySelectorAll("input") ?? []).map((input) => input.value);
};

describe("Workday work history and education", () => {
  it("reads only approved history entries, in order", () => {
    const entries = workdayHistoryEntries([
      ...PACKET,
      { fieldKey: "history.work.3.title", value: "Left", needsUserAction: true },
      { fieldKey: "history.work.4.title", value: null, needsUserAction: false },
    ]);
    expect(entries.map((entry) => [entry.kind, entry.index, entry.details.size])).toEqual([
      ["work", 1, 3],
      ["work", 2, 5],
      ["education", 1, 4],
    ]);
  });

  it("adds a panel per job and school, fills each, and ticks the current job", async () => {
    const root = mount(section("work") + section("education"), ["Bachelor's Degree", "Master's"]);
    const seen: string[] = [];
    const result = await fillWorkdayHistory(root, PACKET, hooks(), (entry) =>
      seen.push(`${entry.label}:${entry.status}`),
    );
    expect(result.notes).toEqual([
      "history:work:undescribed:1",
      "history:work:unlocated:1",
      "history:work:undescribed:2",
      "history:work:added:2",
      "history:education:added:1",
    ]);
    expect(seen).toEqual([
      "Work Experience 1:filling",
      "Work Experience 1:filled",
      "Work Experience 2:filling",
      "Work Experience 2:filled",
      "Education 1:filling",
      "Education 1:filled",
    ]);
    expect(box("workExperience-41", "jobTitle")).toBe("Platform Engineer");
    expect(box("workExperience-41", "companyName")).toBe("Example Labs");
    expect(box("workExperience-41", "location")).toBe("");
    expect(
      (document.getElementById("workExperience-41--currentlyWorkHere") as HTMLInputElement).checked,
    ).toBe(true);
    expect(dateParts("workExperience-41", "startDate")).toEqual(["03", "2021"]);
    expect(dateParts("workExperience-41", "endDate")).toEqual(["", ""]);
    expect(box("workExperience-42", "location")).toBe("Remote");
    expect(dateParts("workExperience-42", "endDate")).toEqual(["09", "2019"]);
    expect(
      (document.getElementById("workExperience-42--currentlyWorkHere") as HTMLInputElement).checked,
    ).toBe(false);
    expect(box("education-41", "schoolName")).toBe("Test University");
    expect(document.getElementById("education-41--degree")?.textContent).toBe("Bachelor's Degree");
    const years = Array.from(
      document.querySelectorAll(
        '[data-automation-id="formField-firstYearAttended"] input, [data-automation-id="formField-lastYearAttended"] input',
      ),
    ).map((input) => (input as HTMLInputElement).value);
    expect(years).toEqual(["2015", "2019"]);
  });

  it("leaves a list answer with no exact option empty and says so", async () => {
    const root = mount(section("education"), ["Bachelor of Arts", "Master's"]);
    const result = await fillWorkdayHistory(root, PACKET, hooks());
    expect(result.outcomes).toEqual([
      expect.objectContaining({ kind: "education", status: "left", left: ["degree"] }),
    ]);
    expect(result.notes).toEqual([
      "history:work:section",
      "history:education:missed:1:degree-match",
      "history:education:added:1",
      "history:education:left:1",
    ]);
    expect(document.getElementById("education-41--degree")?.getAttribute("value")).toBe("");
  });

  it("uses an empty panel the page already shows before pressing Add", async () => {
    const root = mount(section("work", [panel("work", 1)]));
    const result = await fillWorkdayHistory(root, PACKET, hooks());
    expect(result.notes).toEqual([
      "history:work:undescribed:1",
      "history:work:unlocated:1",
      "history:work:undescribed:2",
      "history:work:added:2",
      "history:education:section",
    ]);
    expect(workdayPanels(root.querySelector("[data-kind]") as Element)).toHaveLength(2);
    expect(box("workExperience-41", "jobTitle")).toBe("Platform Engineer");
  });

  it("leaves a section that already holds anything exactly as it is", async () => {
    const root = mount(section("work", [panel("work", 1)]));
    const title = document.getElementById("workExperience-41--jobTitle") as HTMLInputElement;
    title.value = "Kept";
    const result = await fillWorkdayHistory(root, PACKET, hooks());
    expect(result.notes).toEqual(["history:work:present", "history:education:section"]);
    expect(title.value).toBe("Kept");
    expect(workdayPanels(root.querySelector("[data-kind]") as Element)).toHaveLength(1);
  });

  // As the owner's structure dump showed on 2026-12-16: each date part is a spin box that takes
  // typed keys itself and keeps its count in aria-valuenow; writing its value directly is lost.
  const spinBoxes = (scope: Element, takesKeys: boolean) => {
    for (const box of Array.from(
      scope.querySelectorAll<HTMLInputElement>('input[role="spinbutton"]'),
    )) {
      let typed = "";
      box.setAttribute("aria-valuenow", "");
      box.addEventListener("keydown", (event) => {
        if (!takesKeys || !/^[0-9]$/u.test(event.key)) return;
        event.preventDefault();
        typed += event.key;
        box.setAttribute("aria-valuenow", String(Number(typed)));
        box.value = typed;
      });
      // The page draws its own count again, whatever a script wrote into the box.
      box.addEventListener("input", () => {
        box.value = typed;
      });
    }
  };

  it("types each date part into Workday's spin boxes and checks the count they keep", async () => {
    const root = mount(section("work", [panel("work", 1)]));
    spinBoxes(root, true);
    const result = await fillWorkdayHistory(root, PACKET.slice(0, 3), hooks());
    expect(result.outcomes).toEqual([
      expect.objectContaining({ kind: "work", status: "filled", left: [] }),
    ]);
    const months = root.querySelectorAll('[data-automation-id="dateSectionMonth-input"]');
    expect(months[0]?.getAttribute("aria-valuenow")).toBe("3");
  });

  it("names a date the page did not take instead of showing it as filled", async () => {
    const root = mount(section("work", [panel("work", 1)]));
    spinBoxes(root, false);
    const result = await fillWorkdayHistory(root, PACKET.slice(0, 3), hooks());
    expect(result.outcomes).toEqual([
      expect.objectContaining({ kind: "work", status: "left", left: ["start_date"] }),
    ]);
  });

  it("leaves a date that asks for a day to the candidate, and still fills month and year", async () => {
    const root = mount(section("work", [panel("work", 1)]));
    root
      .querySelector('[data-automation-id="formField-startDate"] input')
      ?.insertAdjacentHTML(
        "afterend",
        `<input type="text" role="spinbutton" data-automation-id="dateSectionDay-input">`,
      );
    const result = await fillWorkdayHistory(
      root,
      [...PACKET.slice(0, 3), approved("history.work.1.end_date", "2023-02-01")],
      hooks(),
    );
    const origin = "workExperience-41";
    expect(dateParts(origin, "startDate")).toEqual(["", "", ""]);
    expect(dateParts(origin, "endDate")).toEqual(["02", "2023"]);
    expect(result.outcomes).toEqual([
      expect.objectContaining({ kind: "work", status: "left", left: ["start_date"] }),
    ]);
    expect(result.notes).toContain("history:work:missed:1:start_date-day");
  });

  it("writes a job's role description into its empty box", async () => {
    const root = mount(section("work", [panel("work", 1)]));
    const description = "- Built a synthetic thing\n- Ran a synthetic team";
    const result = await fillWorkdayHistory(
      root,
      [...PACKET.slice(0, 3), approved("history.work.1.description", description)],
      hooks(),
    );
    expect(result.outcomes).toEqual([expect.objectContaining({ status: "filled", left: [] })]);
    expect(box("workExperience-41", "roleDescription")).toBe(description);
  });

  it("chooses the one plain degree level for a saved degree, never a different degree", async () => {
    const root = mount(section("education", [panel("education", 1)]), [
      "Associate's Degree",
      "Bachelor's Degree",
      "Master's Degree",
    ]);
    const result = await fillWorkdayHistory(
      root,
      [
        approved("history.education.1.school", "Test University"),
        approved("history.education.1.degree", "Bachelor of Science"),
      ],
      hooks(),
    );
    expect(result.outcomes).toEqual([expect.objectContaining({ status: "filled", left: [] })]);
    expect(document.getElementById("education-41--degree")?.textContent).toBe("Bachelor's Degree");
    const degree = NEAR.degree?.("B.S. Computer Science") ?? [];
    expect(
      ["bachelor's degree", "bachelor of arts", "master's degree"].filter((o) =>
        degree.some((test) => test(o)),
      ),
    ).toEqual(["bachelor's degree"]);
    expect(NEAR.degree?.("Certificate")).toEqual([]);
  });

  it("matches a degree by its full name before its level, as Workday lists name them", () => {
    // Option names as one employer's Workday Degree list shows them.
    const options = [
      "select one",
      "master of education (ed.m)",
      "associate of science",
      "bachelor of arts",
      "bachelor of engineering",
      "bachelor of science",
      "master of science",
      "master of business administration",
      "doctor of philosophy",
    ];
    const pick = (saved: string) => {
      for (const test of NEAR.degree?.(saved) ?? []) {
        const found = options.filter((option) => test(option));
        if (found.length) return found;
      }
      return [];
    };
    expect(pick("B.S.")).toEqual(["bachelor of science"]);
    expect(pick("BSc")).toEqual(["bachelor of science"]);
    expect(pick("Bachelor of Science in Computer Science")).toEqual(["bachelor of science"]);
    expect(pick("MBA")).toEqual(["master of business administration"]);
    expect(pick("Ed.M")).toEqual(["master of education (ed.m)"]);
    expect(pick("Ph.D.")).toEqual(["doctor of philosophy"]);
    expect(pick("Doctor of Philosophy (Ph.D.)")).toEqual(["doctor of philosophy"]);
    // A level alone names no one degree on this list, so nothing is picked.
    expect(pick("Bachelor's Degree")).toEqual([]);
  });

  it("completes the empty details of an earlier run's entries and writes over nothing", async () => {
    const root = mount(
      section("work", [panel("work", 1)]) + section("education", [panel("education", 1)]),
      ["Bachelor of Arts", "Bachelor of Science"],
    );
    const set = (id: string, value: string) => {
      (document.getElementById(id) as HTMLInputElement).value = value;
    };
    set("workExperience-41--jobTitle", "Platform Engineer");
    set("workExperience-41--companyName", "Example Labs");
    set("workExperience-41--location", "Kept");
    set("education-41--schoolName", "Test University");
    const result = await fillWorkdayHistory(
      root,
      [
        ...PACKET.slice(0, 3),
        approved("history.work.1.location", "Remote"),
        approved("history.work.1.description", "- Built a synthetic thing"),
        approved("history.education.1.school", "Test University"),
        approved("history.education.1.degree", "Bachelor of Science"),
      ],
      hooks(),
    );
    expect(result.outcomes.map((one) => one.left)).toEqual([[], []]);
    expect(result.notes).toEqual([]);
    expect(box("workExperience-41", "location")).toBe("Kept");
    expect(box("workExperience-41", "roleDescription")).toBe("- Built a synthetic thing");
    expect(document.getElementById("education-41--degree")?.textContent).toBe(
      "Bachelor of Science",
    );
  });

  // SYNTHETIC search box that behaves as Workday's public page script does (read 2026-12-22): a
  // click loads the whole list and a late load replaces what is shown; Enter searches when it is
  // released; one result is picked by the page; Escape does nothing; a press outside closes.
  const schoolBox = (options: {
    all: string[];
    loadMs: number;
    finds: (text: string) => string[];
  }) => {
    const root = mount(section("education", [panel("education", 1)]), ["Bachelor of Science"]);
    const question = root.querySelector('[data-automation-id="formField-schoolName"]') as Element;
    question.setAttribute("data-automation-id", "formField-school");
    question.innerHTML =
      '<div data-automation-id="multiSelectContainer" id="school-widget"><div data-automation-id="multiselectInputContainer"><input data-uxi-widget-type="selectinput"></div></div>';
    const input = question.querySelector("input") as HTMLInputElement;
    const state = { loads: 0, searches: [] as string[] };
    const popup = () => document.querySelector('[data-associated-widget="school-widget"]');
    const show = (labels: string[] | "loading") => {
      popup()?.remove();
      const box = document.createElement("div");
      box.setAttribute("data-associated-widget", "school-widget");
      if (labels === "loading") box.setAttribute("aria-busy", "true");
      else
        for (const label of labels) {
          const row = document.createElement("div");
          row.setAttribute("data-automation-id", "promptOption");
          row.textContent = label;
          row.addEventListener("click", () => pick(label));
          box.append(row);
        }
      document.body.append(box);
    };
    const pick = (label: string) => {
      popup()?.remove();
      input.value = "";
      question.insertAdjacentHTML(
        "beforeend",
        '<div data-automation-id="selectedItem"><span data-automation-id="DELETE_charm"></span><div data-automation-id="promptOption"></div></div>',
      );
      const item = question.querySelector('[data-automation-id="selectedItem"]') as Element;
      (item.lastElementChild as Element).textContent = label;
      item.firstElementChild?.addEventListener("click", () => item.remove());
    };
    input.addEventListener("click", () => {
      state.loads++;
      show("loading");
      setTimeout(() => show(options.all), options.loadMs);
    });
    input.addEventListener("keyup", (event) => {
      if (event.key !== "Enter") return;
      state.searches.push(input.value);
      show("loading");
      const found = options.finds(input.value);
      setTimeout(() => {
        if (found.length === 1) pick(found[0] as string);
        else show(found.length ? found : options.all);
      }, 100);
    });
    const outside = (event: Event) => {
      if (!question.contains(event.target as Node) && !popup()?.contains(event.target as Node))
        popup()?.remove();
    };
    document.addEventListener("mousedown", outside);
    return {
      root,
      question,
      state,
      popup,
      done: () => document.removeEventListener("mousedown", outside),
    };
  };
  const SCHOOL = [
    approved("history.education.1.school", "Full Example University"),
    approved("history.education.1.degree", "Bachelor of Science"),
  ];
  const picked = (question: Element) =>
    question.querySelector('[data-automation-id="selectedItem"]')?.textContent;

  it("waits for a slow school list before it searches, and loads it once", async () => {
    const box = schoolBox({
      all: ["Another College", "Some University"],
      loadMs: 1_600,
      finds: () => ["Full Example University", "Full Example University Online"],
    });
    const result = await fillWorkdayHistory(box.root, SCHOOL, hooks());
    box.done();
    expect(result.outcomes[0]?.left).toEqual([]);
    expect(picked(box.question)).toBe("Full Example University");
    expect(box.state).toEqual({ loads: 1, searches: ["Full Example University"] });
  }, 20_000);

  it("searches by the school's own words, and takes out a wrong pick the page made", async () => {
    const box = schoolBox({
      all: ["Another College"],
      loadMs: 20,
      finds: (text) =>
        text === "Full Example" ? ["Full Example University"] : ["Full Example University Online"],
    });
    const result = await fillWorkdayHistory(box.root, SCHOOL, hooks());
    box.done();
    expect(result.outcomes[0]?.left).toEqual([]);
    expect(picked(box.question)).toBe("Full Example University");
    expect(box.state.searches).toEqual(["Full Example University", "Full Example"]);
  }, 20_000);

  // The result list the owner's page showed on 2026-12-22, with a synthetic school name.
  it("picks a school the list holds twice under the same name, never a longer name", async () => {
    const results = [
      "- Full Example University",
      "BUSINESS - Full Example University",
      "Full Example University",
      "Full Example University",
      "Full Example University - Online Program",
    ];
    const box = schoolBox({ all: ["No Items."], loadMs: 20, finds: () => results });
    const result = await fillWorkdayHistory(box.root, SCHOOL, hooks());
    box.done();
    expect(result.outcomes[0]?.left).toEqual([]);
    expect(picked(box.question)).toBe("Full Example University");
    const near = schoolBox({
      all: ["No Items."],
      loadMs: 20,
      finds: () => [results[0], results[1], results[4]] as string[],
    });
    await fillWorkdayHistory(near.root, SCHOOL, hooks());
    near.done();
    expect(picked(near.question)).not.toBe("BUSINESS - Full Example University");
    expect(picked(near.question)).not.toBe("Full Example University - Online Program");
  }, 20_000);

  it("scrolls a long result list, which draws only the rows in view, to the saved school", async () => {
    const all = Array.from(
      { length: 400 },
      (_, n) => `Example ${String(n).padStart(3, "0")} University`,
    );
    all.push("Full Example University");
    const box = schoolBox({ all: ["Another College"], loadMs: 20, finds: () => all });
    // Ten rows of 32 px in view and ten more on each side, as the page's list draws them.
    const draw = new MutationObserver(() => {
      const popup = box.popup();
      if (!popup || popup.children.length < 100) return;
      const drawn = Array.from(popup.children);
      const scroller = document.createElement("div");
      const container = document.createElement("div");
      container.setAttribute("data-automation-id", "activeListContainer");
      let top = 0;
      Object.defineProperties(scroller, {
        clientHeight: { value: 320 },
        scrollHeight: { value: drawn.length * 32 },
        scrollTop: {
          get: () => top,
          set: (to: number) => {
            top = Math.min(to, drawn.length * 32 - 320);
          },
        },
      });
      const show = () => {
        const first = Math.floor(top / 32);
        container.replaceChildren(...drawn.slice(Math.max(0, first - 10), first + 20));
      };
      scroller.addEventListener("scroll", show);
      show();
      scroller.append(container);
      popup.replaceChildren(scroller);
    });
    draw.observe(document.body, { childList: true });
    const result = await fillWorkdayHistory(box.root, SCHOOL, hooks());
    draw.disconnect();
    box.done();
    expect(result.outcomes[0]?.left).toEqual([]);
    expect(picked(box.question)).toBe("Full Example University");
  }, 20_000);

  it("closes the school list it could not use, leaves no wrong pick, and still picks the degree", async () => {
    const box = schoolBox({
      all: ["Another College"],
      loadMs: 20,
      finds: () => ["Full Example University Online"],
    });
    const result = await fillWorkdayHistory(box.root, SCHOOL, hooks());
    box.done();
    expect(result.outcomes[0]?.left).toEqual(["school"]);
    expect(picked(box.question)).toBeUndefined();
    expect(box.popup()).toBeNull();
    expect(document.getElementById("education-41--degree")?.textContent).toBe(
      "Bachelor of Science",
    );
  }, 20_000);

  it("matches a school by its name without punctuation, 'the' or '&'", () => {
    const [school] = NEAR.school?.("The University of Example & Test") ?? [];
    expect(school?.("university of example and test")).toBe(true);
    expect(school?.("university of example")).toBe(false);
  });

  it("does nothing when the run is stopped", async () => {
    const root = mount(section("work"));
    const result = await fillWorkdayHistory(root, PACKET, { ...hooks(), current: () => false });
    expect(result.outcomes).toEqual([]);
    expect(workdayPanels(root.querySelector("[data-kind]") as Element)).toHaveLength(0);
  });
});
