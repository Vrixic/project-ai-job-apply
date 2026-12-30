import { extractGenericForm } from "@ai-job-apply/ats-sdk/extract";
import { formStructureDigestInput } from "@ai-job-apply/ats-sdk/observed-form";
import { pageChallengePresent } from "../providers/challenge";

type Form = ReturnType<typeof extractGenericForm>;
type FormField = Form["fields"][number];

export interface GreenhouseInspection {
  identity: { tenant: string; jobId: string };
  form: ReturnType<typeof extractGenericForm>;
  structure: string;
  resolve(ref: string): readonly Element[];
  /** The board's race question, once the Hispanic or Latino answer has added it. */
  followUp(): { field: FormField; control: Element } | undefined;
  dispose(): void;
}

const HOSTS = new Set(["boards.greenhouse.io", "job-boards.greenhouse.io"]);
const TENANT = /^[a-zA-Z0-9_-]{1,100}$/u;
const JOB = /^[0-9]{1,20}$/u;
const refused = () => new Error("GreenhouseInspectionUnavailable");

/** Global stop signal also applies after the application form has disappeared. */
export function greenhouseChallengePresent(document: Document): boolean {
  return pageChallengePresent(document, refused);
}

/** Exact supported host/path metadata only. This is not provider fixture acceptance. */
export function greenhouseApplicationIdentity(
  value: string,
): { tenant: string; jobId: string } | undefined {
  try {
    const url = new URL(value);
    if (
      value.length > 2048 ||
      url.protocol !== "https:" ||
      !HOSTS.has(url.hostname) ||
      url.port ||
      url.username ||
      url.password
    )
      return undefined;
    const path = /^\/([a-zA-Z0-9_-]+)\/jobs\/([0-9]+)\/?$/u.exec(url.pathname);
    if (path?.[1] && path[2] && TENANT.test(path[1]) && JOB.test(path[2]))
      return { tenant: path[1], jobId: path[2] };
    if (url.pathname !== "/embed/job_app") return undefined;
    const tenant = url.searchParams.get("for") ?? "";
    const jobId = url.searchParams.get("token") ?? "";
    if (
      url.searchParams.getAll("for").length !== 1 ||
      url.searchParams.getAll("token").length !== 1 ||
      !TENANT.test(tenant) ||
      !JOB.test(jobId)
    )
      return undefined;
    return { tenant, jobId };
  } catch {
    return undefined;
  }
}

/**
 * Inspect only the exact top-frame document. Never enters an iframe or reads entered values.
 * Returned structure is a plan input, not authorization to fill, attach or submit.
 */
function captureGreenhouseApplication(document: Document, expectedUrl: string) {
  const identity = greenhouseApplicationIdentity(expectedUrl);
  const challengePresent = greenhouseChallengePresent(document);
  if (
    !identity ||
    document.location.href !== expectedUrl ||
    !document.defaultView ||
    document.defaultView.top !== document.defaultView
  )
    throw refused();
  const roots = document.querySelectorAll("form#application_form, form#application-form");
  if (roots.length !== 1) throw refused();
  const root = roots[0];
  if (!root || root.querySelector("iframe")) throw refused();
  const form = extractGenericForm(root);
  form.challengePresent ||= challengePresent;
  if (form.fields.length === 0) throw refused();

  // Resolve by stable provider attributes, never by the extractor's positional fN handles.
  // The complete normalized structure is checked again before any later consumer uses a handle.
  const controls = Array.from(root.querySelectorAll("input, textarea, select")).filter(
    (control) =>
      !control.hasAttribute("disabled") &&
      !["hidden", "submit", "button", "reset", "image", "password"].includes(
        (control.getAttribute("type") ?? "").toLowerCase(),
      ),
  );
  const handles = new Map<string, readonly Element[]>();
  const idCounts = new Map<string, number>();
  for (const element of Array.from(document.querySelectorAll("[id]"))) {
    const id = element.getAttribute("id") ?? "";
    idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
  }
  for (const field of form.fields) {
    if (!field.name) throw refused();
    const matches = controls.filter(
      (control) =>
        (control.getAttribute("name") || control.getAttribute("id") || "")
          .replace(/\s+/gu, " ")
          .trim() === field.name,
    );
    if (
      matches.length === 0 ||
      (field.type !== "radio" && matches.length !== 1) ||
      (field.type === "radio" &&
        matches.some((control) => control.getAttribute("type")?.toLowerCase() !== "radio"))
    )
      throw refused();
    for (const control of matches) {
      const id = control.getAttribute("id");
      if (id && idCounts.get(id) !== 1) throw refused();
    }
    handles.set(field.ref, Object.freeze(matches));
  }
  return {
    identity,
    form,
    root,
    handles,
    structure: formStructureDigestInput(form),
    stable: stableStructure(form),
  };
}

/** The structure without upload controls: a board may replace one once it accepts a file. */
function stableStructure(form: Form) {
  return formStructureDigestInput({
    ...form,
    fields: form.fields.filter((field) => field.type !== "file"),
  });
}

/**
 * The one question the board itself adds while its form is being answered: "No" to its voluntary
 * "Are you Hispanic/Latino?" shows an optional race list right after it (seen on a public form on
 * 2026-12-30). Only that exact optional list counts, and only on a form that did not have it.
 */
function addedRaceQuestion(original: Form, fresh: Form): FormField | undefined {
  if (original.fields.some((field) => field.name === "race")) return undefined;
  const at = fresh.fields.findIndex((field) => field.name === "race");
  const field = fresh.fields[at];
  return field &&
    fresh.fields[at - 1]?.name === "hispanic_ethnicity" &&
    !field.required &&
    field.type === "unknown" &&
    /\brace\b/iu.test(field.label)
    ? field
    : undefined;
}

export function inspectGreenhouseApplication(
  document: Document,
  expectedUrl: string,
): GreenhouseInspection {
  const captured = captureGreenhouseApplication(document, expectedUrl);
  const { identity, form, root, handles, structure, stable } = captured;
  let disposed = false;
  const reread = () => {
    if (disposed) throw refused();
    const fresh = captureGreenhouseApplication(document, expectedUrl);
    const added = addedRaceQuestion(form, fresh.form);
    const unchanged = added
      ? stableStructure({
          ...fresh.form,
          fields: fresh.form.fields.filter((field) => field !== added),
        })
      : fresh.stable;
    if (unchanged !== stable || fresh.root !== root) throw refused();
    return { fresh, added };
  };
  return {
    identity,
    form,
    structure,
    /** A changed URL, root, structure, challenge or control identity invalidates all handles. */
    resolve(ref: string): readonly Element[] {
      const { fresh } = reread();
      // Refs are positions, and a replaced upload control shifts them. The field's name is its identity.
      const name = form.fields.find((field) => field.ref === ref)?.name;
      const original = handles.get(ref);
      const currentRef = fresh.form.fields.find((field) => field.name === name)?.ref;
      const current = currentRef === undefined ? undefined : fresh.handles.get(currentRef);
      if (
        !original ||
        !current ||
        original.length !== current.length ||
        original.some((control, index) => control !== current[index] || !control.isConnected)
      )
        throw refused();
      return original;
    },
    followUp() {
      const { fresh, added } = reread();
      const controls = added ? fresh.handles.get(added.ref) : undefined;
      return added && controls?.length === 1 && controls[0]
        ? { field: added, control: controls[0] }
        : undefined;
    },
    dispose() {
      disposed = true;
      handles.clear();
    },
  };
}
