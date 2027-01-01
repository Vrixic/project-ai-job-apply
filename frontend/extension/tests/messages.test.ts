import { describe, expect, it } from "vitest";
import { parseExtensionMessage } from "../lib/messages";

describe("extension message boundary", () => {
  it("accepts only exact known requests", () => {
    expect(parseExtensionMessage({ action: "status" })).toEqual({ action: "status" });
    expect(parseExtensionMessage({ action: "capture_clicked" })).toEqual({
      action: "capture_clicked",
    });
    // The panel cannot name a page: only the worker knows which one was clicked.
    expect(parseExtensionMessage({ action: "capture_clicked", tabId: 7 })).toBeUndefined();
    expect(parseExtensionMessage({ action: "shared_jobs_refresh" })).toEqual({
      action: "shared_jobs_refresh",
    });
    expect(
      parseExtensionMessage({ action: "shared_jobs_refresh", owner: "forbidden" }),
    ).toBeUndefined();
    expect(parseExtensionMessage({ action: "clear_queue" })).toEqual({ action: "clear_queue" });
    expect(parseExtensionMessage({ action: "retry_stopped" })).toEqual({
      action: "retry_stopped",
    });
    expect(
      parseExtensionMessage({
        action: "enqueue",
        approvedFields: ["title", "location"],
        intent: "contribute",
      }),
    ).toEqual({ action: "enqueue", approvedFields: ["title", "location"], intent: "contribute" });
    expect(parseExtensionMessage({ action: "status", token: "forbidden" })).toBeUndefined();
    expect(
      parseExtensionMessage({
        action: "enqueue",
        approvedFields: ["privateNote"],
        intent: "contribute",
      }),
    ).toBeUndefined();
    expect(parseExtensionMessage({ action: "unknown" })).toBeUndefined();
    const contributionId = "018f0000-0000-7000-8000-000000000004";
    expect(parseExtensionMessage({ action: "contribution_refresh", contributionId })).toEqual({
      action: "contribution_refresh",
      contributionId,
    });
    expect(parseExtensionMessage({ action: "withdraw", confirmed: true, contributionId })).toEqual({
      action: "withdraw",
      confirmed: true,
      contributionId,
    });
    expect(parseExtensionMessage({ action: "withdraw", contributionId })).toBeUndefined();
    expect(
      parseExtensionMessage({ action: "cancel_contribution", contributionId }),
    ).toBeUndefined();
    expect(
      parseExtensionMessage({ action: "cancel_contribution", contributionId, confirmed: true }),
    ).toEqual({ action: "cancel_contribution", contributionId, confirmed: true });
    expect(
      parseExtensionMessage({
        action: "cancel_contribution",
        contributionId,
        confirmed: true,
        token: "forbidden",
      }),
    ).toBeUndefined();
    const evidenceDigestSha256 = "a".repeat(64);
    expect(
      parseExtensionMessage({
        action: "appeal",
        confirmed: true,
        contributionId,
        evidenceDigestSha256,
      }),
    ).toEqual({ action: "appeal", confirmed: true, contributionId, evidenceDigestSha256 });
    expect(
      parseExtensionMessage({
        action: "appeal",
        confirmed: true,
        contributionId,
        evidenceText: "raw evidence",
      }),
    ).toBeUndefined();
  });

  it("accepts a fill-only apply only with the exact flag and link", () => {
    const reviewLink = "https://workspace.example.invalid/jobs?application=a&job=b";
    expect(
      parseExtensionMessage({ action: "application_native_apply", reviewLink, fillOnly: true }),
    ).toEqual({ action: "application_native_apply", reviewLink, fillOnly: true });
    expect(
      parseExtensionMessage({ action: "application_native_apply", reviewLink, fillOnly: false }),
    ).toBeUndefined();
    expect(
      parseExtensionMessage({ action: "application_native_apply", reviewLink, extra: true }),
    ).toBeUndefined();
    expect(parseExtensionMessage({ action: "application_native_apply", reviewLink })).toEqual({
      action: "application_native_apply",
      reviewLink,
    });
  });

  it("accepts the choice-step flag only on a fill-only apply, with exact values", () => {
    const reviewLink = "https://app.example/review";
    expect(
      parseExtensionMessage({
        action: "application_native_apply",
        reviewLink,
        fillOnly: true,
        skipChoices: true,
      }),
    ).toEqual({
      action: "application_native_apply",
      reviewLink,
      fillOnly: true,
      skipChoices: true,
    });
    expect(
      parseExtensionMessage({
        action: "application_native_apply",
        reviewLink,
        fillOnly: true,
        skipDraftOffer: true,
        skipChoices: true,
      }),
    ).toEqual({
      action: "application_native_apply",
      reviewLink,
      fillOnly: true,
      skipDraftOffer: true,
      skipChoices: true,
    });
    for (const bad of [
      { action: "application_native_apply", reviewLink, skipChoices: true },
      { action: "application_native_apply", reviewLink, fillOnly: true, skipChoices: "yes" },
      { action: "application_native_apply", reviewLink, fillOnly: true, skipChoices: false },
      { action: "application_native_apply", reviewLink, fillOnly: true, answers: [] },
    ])
      expect(parseExtensionMessage(bad)).toBeUndefined();
  });

  it("accepts a restricted-answer confirmation only with a link, a plain ref and a boolean", () => {
    const reviewLink = "https://app.example/review";
    expect(
      parseExtensionMessage({
        action: "application_native_choice_confirm",
        reviewLink,
        ref: "f4",
        accept: true,
      }),
    ).toEqual({ action: "application_native_choice_confirm", reviewLink, ref: "f4", accept: true });
    const show = { action: "application_native_show_question", index: 2, label: "Why us?" };
    expect(parseExtensionMessage(show)).toEqual(show);
    expect(parseExtensionMessage({ ...show, index: -1 })).toBeUndefined();
    expect(parseExtensionMessage({ ...show, answer: "x" })).toBeUndefined();
    expect(parseExtensionMessage({ action: "application_native_choices", reviewLink })).toEqual({
      action: "application_native_choices",
      reviewLink,
    });
    for (const bad of [
      { action: "application_native_choice_confirm", reviewLink, ref: "f4" },
      { action: "application_native_choice_confirm", reviewLink, ref: "f 4", accept: true },
      { action: "application_native_choice_confirm", reviewLink, ref: "f4", accept: "yes" },
      {
        action: "application_native_choice_confirm",
        reviewLink,
        ref: "f4",
        accept: true,
        option: "",
      },
      {
        action: "application_native_choice_confirm",
        reviewLink,
        ref: "f4",
        accept: true,
        option: "Yes",
        extra: true,
      },
      { action: "application_native_choices", reviewLink, answers: [] },
    ])
      expect(parseExtensionMessage(bad)).toBeUndefined();
  });
});

it("accepts a look for the form and its opening with the review link and nothing else", () => {
  for (const action of [
    "application_native_find_form",
    "application_native_site",
    "application_native_follow_apply",
    "application_native_open_form",
  ]) {
    const message = { action, reviewLink: "https://candidate.example/jobs" };
    expect(parseExtensionMessage(message)).toEqual(message);
    // The page to open is never the sender's to choose.
    expect(parseExtensionMessage({ ...message, formUrl: "https://evil.example" })).toBeUndefined();
    const automatic = { ...message, automatic: true };
    expect(parseExtensionMessage(automatic)).toEqual(
      ["application_native_find_form", "application_native_site"].includes(action)
        ? undefined
        : automatic,
    );
  }
});
