// @vitest-environment jsdom

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProfileArea } from "./profile-area";

const router = { replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const at = "2026-10-22T12:00:00.000Z";
const skillId = "019d04cf-1f80-7000-8000-000000000011";
const draftId = "019d04cf-1f80-7000-8000-000000000012";
const importId = "019d04cf-1f80-7000-8000-000000000013";

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: unknown;
}

let root: Root;
let container: HTMLDivElement;
let calls: Call[];
let skills: Array<Record<string, unknown>>;
let jobs: Array<Record<string, unknown>>;
let reorderStatus: number;
let saveDraftStatus: (id: string) => number;
let drafts: Array<Record<string, unknown>>;
let personal: Record<string, unknown> | undefined;

function skill(name: string, version = 1) {
  return {
    id: skillId,
    name,
    version,
    origin: "entered",
    displayOrder: 0,
    createdAt: at,
    updatedAt: at,
  };
}

function job(id: number, company: string, startDate: string, endDate?: string) {
  return {
    id: `019d04cf-1f80-7000-8000-0000000001${id}`,
    company,
    title: "Developer",
    startDate,
    ...(endDate ? { endDate } : {}),
    version: 1,
    origin: "entered",
    displayOrder: id - 10,
    createdAt: at,
    updatedAt: at,
  };
}

const foundSkill = (id: string, name: string) => ({
  id,
  importId,
  section: "skill",
  values: { name },
  createdAt: at,
});

function respond(method: string, path: string, body: unknown): Response {
  const draft = /import-drafts\/([^/]+)(\/save)?$/u.exec(path);
  if (draft && method !== "GET") {
    const id = draft[1] as string;
    const status = draft[2] ? saveDraftStatus(id) : 204;
    if (status >= 400) return Response.json({ code: "x" }, { status });
    const found = drafts.find((item) => item.id === id);
    if (!found) return Response.json({ code: "not_found" }, { status: 404 });
    drafts = drafts.filter((item) => item.id !== id);
    if (!draft[2]) return new Response(null, { status: 204 });
    if (found.section === "personal") {
      personal = {
        ...(body as { values: object }).values,
        version: 1,
        origin: "imported",
        createdAt: at,
        updatedAt: at,
      };
      return Response.json({ section: "personal", version: 1 }, { status: 201 });
    }
    skills = [...skills, { ...skill((found.values as { name: string }).name), id }];
    return Response.json({ section: "skill", entryId: id, version: 1 }, { status: 201 });
  }
  if (method === "GET" && path === "/api/platform/profile/education-entries") {
    return Response.json({ entries: [] });
  }
  if (method === "GET" && path === "/api/platform/profile/application-answers") {
    return Response.json({ answers: [] });
  }
  if (method === "GET" && path === "/api/platform/profile/work-experience-entries") {
    return Response.json({ entries: jobs });
  }
  if (method === "POST" && path === "/api/platform/profile/work-experience-entries/reorder") {
    if (reorderStatus !== 200) return Response.json({ code: "x" }, { status: reorderStatus });
    const ids = (body as { orderedEntryIds: string[] }).orderedEntryIds;
    jobs = ids.map((id, displayOrder) => ({
      ...(jobs.find((item) => item.id === id) as Record<string, unknown>),
      displayOrder,
    }));
    return Response.json({ entries: jobs });
  }
  if (method === "GET" && path === "/api/platform/profile/import-drafts") {
    return Response.json({ drafts });
  }
  if (method === "GET" && path === "/api/platform/profile/personal") {
    if (personal) return Response.json(personal);
    return Response.json({ code: "not_found" }, { status: 404 });
  }
  if (method === "GET" && path === "/api/platform/profile/skill-entries") {
    return Response.json({ entries: skills });
  }
  if (method === "POST" && path === "/api/platform/profile/skill-entries") {
    skills = [skill((body as { name: string }).name)];
    return Response.json(skills[0], { status: 201 });
  }
  if (method === "DELETE" && path.startsWith(`/api/platform/profile/skill-entries/${skillId}`)) {
    skills = [];
    return new Response(null, { status: 204 });
  }
  return Response.json({ code: "not_found" }, { status: 404 });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.stubGlobal("React", React);
  skills = [];
  jobs = [];
  personal = undefined;
  reorderStatus = 200;
  saveDraftStatus = () => 201;
  router.replace.mockClear();
  drafts = [
    {
      id: draftId,
      importId,
      section: "skill",
      values: { name: "Go" },
      createdAt: at,
    },
  ];
  calls = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    const method = (init.method ?? "GET").toUpperCase();
    const [path = ""] = String(input).split("?");
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({
      method,
      path: String(input),
      headers: (init.headers ?? {}) as Record<string, string>,
      body,
    });
    return respond(method, path, body);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const render = async () => {
  await act(async () =>
    root.render(
      <ProfileArea authenticated name="Synthetic Person" preferences={<p>Preferences panel</p>} />,
    ),
  );
  await flush();
};
const buttonNamed = (name: string) => {
  const found = Array.from(container.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
};
const click = async (name: string) => {
  await act(async () => buttonNamed(name).click());
  await flush();
};

const type = (input: HTMLInputElement | null | undefined, value: string) =>
  act(async () => {
    if (!input) throw new Error("expected a field");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const selected = () => container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
const question = () => container.querySelector("dialog.screening-dialog");
const bar = () => container.querySelector<HTMLElement>(".unsaved-bar");
const writes = () => calls.filter((call) => call.method !== "GET");
const openAt = async (address: string, check: () => void | Promise<void>) => {
  window.history.replaceState(null, "", address);
  try {
    await render();
    await check();
  } finally {
    window.history.replaceState(null, "", "/");
  }
};

describe("ProfileArea", () => {
  it("shows five sections, as tabs and as one menu, and only the selected panel", async () => {
    await render();
    const names = ["Personal", "Background", "Job answers", "Saved answers", "Equal employment"];
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'));
    expect(tabs.map((tab) => tab.textContent?.replace(/\d* \(.*\)/u, ""))).toEqual(names);
    const menu = container.querySelector<HTMLSelectElement>(".profile-menu select");
    expect(Array.from(menu?.options ?? []).map((option) => option.textContent)).toEqual([
      "Personal (1 of 5)",
      "Background (2 of 5), 1 to review",
      "Job answers (3 of 5)",
      "Saved answers (4 of 5)",
      "Equal employment (5 of 5)",
    ]);
    expect(container.textContent).toContain(
      "1 detail found in your resume is waiting for your review.",
    );
    expect(selected()).toBe("Personal");
    // Beside the suggestions themselves the banner would only repeat them.
    await click("Review skills");
    expect(selected()).toContain("Background");
    expect(container.textContent).not.toContain("waiting for your review");
    await act(async () => {
      if (!menu) throw new Error("expected the menu");
      menu.value = "jobAnswers";
      menu.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(selected()).toBe("Job answers");
    expect(container.textContent).toContain("Preferences panel");
  });

  it.each([
    ["personal", "Personal", "Employers ask for these four"],
    ["education", "Background", "No education saved yet."],
    ["workExperience", "Background", "No work experience saved yet."],
    ["skill", "Background", "Found in your resume (1)"],
    ["screening", "Job answers", "Are you legally authorized to work in the United States?"],
    ["salary", "Job answers", "Desired annual salary (US dollars)"],
    ["preferences", "Job answers", "Preferences panel"],
    ["applicationAnswer", "Saved answers", "No answers saved yet."],
    ["equalEmployment", "Equal employment", "Voluntary self-identification"],
  ])("still leads an old link to %s to the right section", async (tab, section, words) => {
    await openAt(`/profile?tab=${tab}`, () => {
      expect(selected()?.replace(/\d.*/u, "")).toBe(section);
      const panel = container.querySelector('[role="tabpanel"]:not([hidden])');
      expect(panel?.textContent).toContain(words);
    });
  });

  it("leads a missing basic to its own field", async () => {
    vi.stubGlobal("fetch", async (input: string) => {
      const path = String(input);
      if (path.endsWith("/resumes")) return Response.json({ documents: [] });
      if (path.endsWith("/application-answers")) return Response.json({ answers: [] });
      if (path.endsWith("-entries")) return Response.json({ entries: [] });
      if (path.endsWith("/import-drafts")) return Response.json({ drafts: [] });
      return Response.json({ code: "not_found" }, { status: 404 });
    });
    await openAt("/profile?tab=salary&from=apply", async () => {
      await vi.waitFor(() =>
        expect((document.activeElement as HTMLElement | null)?.dataset.needs).toBe("salary"),
      );
      expect(container.querySelector('.setup-return a[href="/get-ready"]')).not.toBeNull();
    });
  });

  it("adds a skill with a versioned, idempotent request and deletes it only from Edit, after confirming", async () => {
    await render();
    await click("Background1 (1 to review)");
    await click("Add skill");
    await type(container.querySelector<HTMLInputElement>('input[name="name"]'), "TypeScript");
    await click("Add skill");
    const created = calls.find(
      (call) => call.method === "POST" && call.path.endsWith("/skill-entries"),
    );
    expect(created?.body).toEqual({ name: "TypeScript" });
    expect(created?.headers["idempotency-key"]).toMatch(/^profile-/u);
    expect(() => buttonNamed("Delete TypeScript")).toThrow();
    await click("Edit TypeScript");
    await click("Delete TypeScript");
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
    expect(document.activeElement?.textContent).toBe("Keep it");
    await click("Confirm delete TypeScript");
    const deleted = calls.find((call) => call.method === "DELETE");
    expect(deleted?.path).toBe(`/api/platform/profile/skill-entries/${skillId}?expectedVersion=1`);
    expect(container.textContent).toContain("No skills saved yet.");
  });
});

describe("found skills", () => {
  const second = "019d04cf-1f80-7000-8000-000000000014";
  const third = "019d04cf-1f80-7000-8000-000000000015";
  const saves = () => writes().filter((call) => call.path.endsWith("/save"));
  const removals = () => writes().filter((call) => call.method === "DELETE");
  beforeEach(() => {
    drafts = [foundSkill(draftId, "Go"), foundSkill(second, "Redis"), foundSkill(third, "Vue")];
  });
  const open = async () => {
    await render();
    await click("Review skills");
  };

  it("saves nothing before the press, then the ticked ones, and removes only the unticked", async () => {
    await open();
    expect(container.textContent).toContain(
      "Nothing is part of your profile until you save it. Press one to leave it out.",
    );
    await click("Redis");
    expect(writes()).toEqual([]);
    expect(container.textContent).toContain("The 1 you left out is removed from this list");
    await click("Save 2 skills");
    expect(saves().map((call) => call.path)).toEqual([
      `/api/platform/profile/import-drafts/${draftId}/save`,
      `/api/platform/profile/import-drafts/${third}/save`,
    ]);
    expect(saves().every((call) => JSON.stringify(call.body) === "{}")).toBe(true);
    expect(removals().map((call) => call.path)).toEqual([
      `/api/platform/profile/import-drafts/${second}`,
    ]);
    expect(container.textContent).toContain("Saved 2 skills from your resume. Left out 1.");
    expect(container.textContent).not.toContain("Found in your resume");
  });

  it("keeps what was not saved after a failure, and repeats it without saving anything twice", async () => {
    saveDraftStatus = (id) => (id === second ? 503 : 201);
    await open();
    await click("Vue");
    await click("Save 2 skills");
    expect(container.textContent).toContain("Saved 1 skill from your resume.");
    expect(container.textContent).toContain("so try again");
    // Nothing is thrown away while the save is unfinished, and the choice is remembered.
    expect(removals()).toEqual([]);
    expect(buttonNamed("Vue").getAttribute("aria-pressed")).toBe("false");
    saveDraftStatus = () => 201;
    await click("Save 1 skill");
    const keys = saves()
      .filter((call) => call.path.includes(second))
      .map((call) => call.headers["idempotency-key"]);
    expect(keys).toHaveLength(2);
    expect(new Set(keys).size).toBe(1);
    expect(saves().filter((call) => call.path.includes(draftId))).toHaveLength(1);
    expect(skills.map((item) => item.name)).toEqual(["Go", "Redis"]);
  });

  it("leaves a refused skill in the list", async () => {
    saveDraftStatus = (id) => (id === draftId ? 409 : 201);
    await open();
    await click("Save 3 skills");
    expect(container.textContent).toContain("Saved 2 skills from your resume. 1 skill could not");
    expect(buttonNamed("Go").getAttribute("aria-pressed")).toBe("true");
    expect(removals()).toEqual([]);
  });
});

describe("work experience order", () => {
  beforeEach(() => {
    drafts = [];
    jobs = [
      job(10, "Oldest Co", "2010-01-01", "2012-01-01"),
      job(11, "Now Co", "2022-01-01"),
      job(12, "Middle Co", "2015-01-01", "2020-01-01"),
    ];
  });
  const shown = () =>
    Array.from(container.querySelectorAll(".profile-entry strong")).map((item) => item.textContent);

  it("shows and stores the newest first, without Up or Down", async () => {
    await render();
    await click("Background");
    expect(shown()).toEqual([
      "Developer at Now Co",
      "Developer at Middle Co",
      "Developer at Oldest Co",
    ]);
    const orders = calls.filter((call) => call.path.endsWith("/reorder"));
    expect(orders).toHaveLength(1);
    expect(orders[0]?.body).toEqual({
      orderedEntryIds: [11, 12, 10].map((n) => `019d04cf-1f80-7000-8000-0000000001${n}`),
    });
    const names = Array.from(container.querySelectorAll("button")).map((b) => b.textContent);
    expect(names).not.toContain("Up");
    expect(names).not.toContain("Down");
  });

  it("still shows the newest first when the order could not be stored", async () => {
    reorderStatus = 503;
    await render();
    await click("Background");
    expect(shown()[0]).toBe("Developer at Now Co");
    expect(container.textContent).not.toContain("temporarily unavailable.Try again");
  });
});

describe("editing where the entry is", () => {
  const form = () => container.querySelector("form.profile-entry-open");
  beforeEach(() => {
    drafts = [];
    jobs = [job(11, "Now Co", "2022-01-01"), job(12, "Middle Co", "2015-01-01", "2020-01-01")];
  });

  it("opens the form in the entry's place, named, and gives focus back to it", async () => {
    await render();
    await click("Background");
    await click("Edit Developer at Now Co");
    expect(form()?.closest("li")).toBe(container.querySelector(".profile-entry-list li"));
    expect(document.activeElement?.textContent).toBe("Edit Developer at Now Co");
    expect(() => buttonNamed("Edit Developer at Now Co")).toThrow();
    await click("Cancel");
    expect(form()).toBeNull();
    expect(document.activeElement).toBe(buttonNamed("Edit Developer at Now Co"));
  });

  it("opens an empty form where the Add button was", async () => {
    await render();
    await click("Background");
    await click("Add job");
    expect(document.activeElement?.textContent).toBe("Add a job");
    expect(form()?.closest("li")).toBeNull();
  });
});

describe("details found in a resume", () => {
  const field = (label: string) => {
    const found = Array.from(container.querySelectorAll("label")).find(
      (item) => item.textContent === label,
    );
    return document.getElementById(found?.htmlFor ?? "") as HTMLInputElement;
  };
  const closing = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  beforeEach(() => {
    drafts = [
      {
        id: draftId,
        importId,
        section: "personal",
        values: {
          fullName: "Other Name",
          phone: "+1 503 555 0100",
          links: [{ kind: "github", url: "https://github.com/synthetic" }],
        },
        createdAt: at,
      },
    ];
  });

  it("fills only empty boxes, says so, and neither saves them nor asks about them", async () => {
    await render();
    expect(field("Full name").value).toBe("Synthetic Person");
    expect(field("Phone").value).toBe("+1 503 555 0100");
    expect(field("GitHub address").value).toBe("https://github.com/synthetic");
    expect(container.textContent).toContain("From your resume. Save to use it.");
    expect(container.textContent).toContain("Your resume says Other Name.");
    expect(bar()?.hidden).toBe(true);
    expect(closing()).toBe(false);
    expect(writes()).toEqual([]);
  });

  it("opens the folded part that holds a suggestion, and keeps it open while it is edited", async () => {
    await render();
    const links = field("GitHub address").closest("details") as HTMLDetailsElement;
    expect(links.open).toBe(true);
    expect(container.querySelectorAll("details[open]")).toHaveLength(1);
    await type(field("GitHub address"), "https://github.com/other");
    expect(links.open).toBe(true);
  });

  it("saves what the boxes hold, and takes the suggestion off the list", async () => {
    await render();
    await click("Save personal details");
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.path).toBe(`/api/platform/profile/import-drafts/${draftId}/save`);
    expect(writes()[0]?.body).toEqual({
      expectedPersonalVersion: 0,
      values: {
        fullName: "Synthetic Person",
        phone: "+1 503 555 0100",
        links: [{ kind: "github", url: "https://github.com/synthetic" }],
      },
    });
    expect(container.textContent).toContain("Saved your personal details.");
    expect(container.textContent).not.toContain("Your resume says");
    expect(container.textContent).not.toContain("From your resume");
  });

  it("never replaces a saved detail, and does not bring back one that was cleared", async () => {
    personal = {
      fullName: "Saved Person",
      phone: "+1 503 555 0199",
      version: 3,
      origin: "entered",
      createdAt: at,
      updatedAt: at,
    };
    await render();
    expect(field("Phone").value).toBe("+1 503 555 0199");
    expect(container.textContent).toContain("Your resume says +1 503 555 0100.");
    await click("Use it: phone from your resume");
    expect(field("Phone").value).toBe("+1 503 555 0100");
    expect(closing()).toBe(true);
    await type(field("GitHub address"), "");
    expect(field("GitHub address").value).toBe("");
  });

  it("still saves the form when the suggestion is gone", async () => {
    await render();
    drafts = [];
    await click("Save personal details");
    expect(writes().map((call) => [call.method, call.path.split("/").at(-1)])).toEqual([
      ["POST", "save"],
      ["PUT", "personal"],
    ]);
  });

  it("empties the boxes again when the details are discarded", async () => {
    await render();
    await click("Discard resume details");
    expect(writes().map((call) => call.method)).toEqual(["DELETE"]);
    expect(field("Phone").value).toBe("");
    expect(field("Full name").value).toBe("Synthetic Person");
    expect(container.textContent).not.toContain("Discard resume details");
  });
});

describe("unsaved changes", () => {
  const nameField = () => container.querySelector<HTMLInputElement>('[data-needs="name"]');
  const link = () => {
    const anchor = document.createElement("a");
    anchor.href = "/jobs?view=saved";
    container.append(anchor);
    return anchor;
  };
  beforeEach(() => {
    drafts = [];
  });
  const closing = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("shows nothing and asks nothing until something changes", async () => {
    await render();
    expect(bar()?.hidden).toBe(true);
    expect(closing()).toBe(false);
  });

  it("shows Save, asks before a link leaves, and keeps the text when staying or changing section", async () => {
    await render();
    await type(nameField(), "Rowan J. Ellery");
    expect(bar()?.hidden).toBe(false);
    expect(bar()?.textContent).toContain("Changes not saved");
    expect(closing()).toBe(true);
    const anchor = link();
    await act(async () => anchor.click());
    expect(router.replace).not.toHaveBeenCalled();
    expect(question()?.hasAttribute("open")).toBe(true);
    await click("Stay here");
    expect(question()?.hasAttribute("open")).toBe(false);
    await click("Background");
    expect(question()?.hasAttribute("open")).toBe(false);
    expect(bar()?.textContent).toContain("Changes not saved in Personal");
    await click("Personal");
    expect(nameField()?.value).toBe("Rowan J. Ellery");
    await act(async () => anchor.click());
    await click("Continue without saving");
    expect(router.replace).toHaveBeenCalledWith("/jobs?view=saved");
    anchor.remove();
  });

  it("keeps the text and stays when the save fails", async () => {
    await render();
    await type(nameField(), "Rowan J. Ellery");
    const anchor = link();
    await act(async () => anchor.click());
    await click("Save and continue");
    expect(writes().at(-1)?.path).toBe("/api/platform/profile/personal");
    expect(router.replace).not.toHaveBeenCalled();
    expect(nameField()?.value).toBe("Rowan J. Ellery");
    expect(bar()?.textContent).toContain("Not saved.");
    anchor.remove();
  });

  it("asks when Back is pressed", async () => {
    await render();
    await type(nameField(), "Rowan J. Ellery");
    await act(async () => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(question()?.hasAttribute("open")).toBe(true);
  });

  it("asks before another entry replaces a changed form", async () => {
    await render();
    await click("Background");
    await click("Add skill");
    await type(container.querySelector<HTMLInputElement>('input[name="name"]'), "TypeScript");
    skills = [];
    await click("Save");
    expect(bar()?.textContent).toContain("Changes saved");
    await click("Edit TypeScript");
    await type(container.querySelector<HTMLInputElement>('input[name="name"]'), "JavaScript");
    await click("Add skill");
    expect(question()?.hasAttribute("open")).toBe(true);
  });

  it("opens the folded part that holds a wrong link", async () => {
    await render();
    const links = Array.from(container.querySelectorAll("details"))[1] as HTMLDetailsElement;
    expect(links.open).toBe(false);
    await type(links.querySelector("input"), "linkedin");
    await click("Save");
    expect(links.open).toBe(true);
    expect(writes()).toEqual([]);
    expect(container.textContent).toContain("starts with https://");
  });
});
