import { HISTORY_DESCRIPTION_CHARACTERS } from "@ai-job-apply/applications-service";
import { describe, expect, it } from "vitest";
import { profileHistory, roleDescription } from "./applications-runtime.js";

// Synthetic entries only.
describe("a saved job's role description", () => {
  it("is its bullet points, one line each, in the saved order", () => {
    expect(roleDescription(["Built a thing", "  ", "Ran a team"])).toBe(
      "- Built a thing\n- Ran a team",
    );
    expect(roleDescription([])).toBeUndefined();
    expect(roleDescription(undefined)).toBeUndefined();
  });

  it("takes only whole bullet points up to the packet's limit", () => {
    const bullet = "y".repeat(498);
    const description = roleDescription(Array.from({ length: 20 }, () => bullet)) ?? "";
    expect(description.length).toBeLessThanOrEqual(HISTORY_DESCRIPTION_CHARACTERS);
    expect(description.split("\n").every((line) => line === `- ${bullet}`)).toBe(true);
  });

  it("reaches the work history read from the Profile", async () => {
    const history = await profileHistory(
      async (_user, section) =>
        section === "workExperience"
          ? [
              {
                id: "11111111-1111-4111-8111-111111111111",
                company: "Example Labs",
                title: "Engineer",
                bullets: ["Built a thing"],
              },
            ]
          : [],
      "22222222-2222-4222-8222-222222222222",
    );
    expect(history.work[0]?.description).toBe("- Built a thing");
  });
});
