import { describe, expect, it } from "vitest";
import {
  validateCoverLetterDraftFindings,
  validateProviderControlInput,
} from "./cover-letter-provider-control-contract.js";

const documentId = "018f8f8f-8f8f-7f8f-8f8f-8f8f8f8f8f8f";
const reference = {
  id: "018f8f8f-8f8f-7f8f-8f8f-8f8f8f8f8f90",
  documentId,
  purpose: "provider_dispatch",
  requestSha256: "a".repeat(64),
};
const settle = (extra: Record<string, unknown>, action = "settle") => ({
  schemaVersion: 1,
  action,
  documentId,
  reference,
  ...extra,
});

describe("cover-letter draft findings are a fixed content-free vocabulary", () => {
  it("accepts only known codes, once each", () => {
    expect(validateCoverLetterDraftFindings(["ungrounded_number", "unknown_fact"])).toBe(true);
    expect(validateCoverLetterDraftFindings([])).toBe(false);
    expect(validateCoverLetterDraftFindings(["ungrounded_number", "ungrounded_number"])).toBe(
      false,
    );
    expect(validateCoverLetterDraftFindings(["Jane Doe led a team of 12"])).toBe(false);
    expect(validateCoverLetterDraftFindings([{ code: "unknown_fact", paragraph: 1 }])).toBe(false);
    expect(validateCoverLetterDraftFindings("unknown_fact")).toBe(false);
  });

  it("is carried only by a positive settlement", () => {
    expect(validateProviderControlInput(settle({}))).toBe(true);
    expect(validateProviderControlInput(settle({ findings: ["sensitive_content"] }))).toBe(true);
    expect(validateProviderControlInput(settle({ findings: ["free text"] }))).toBe(false);
    expect(
      validateProviderControlInput(settle({ findings: ["sensitive_content"] }, "settle_rejected")),
    ).toBe(false);
  });
});
