import { describe, expect, it } from "vitest";
import { deterministicTriage } from "../../src/triage/fake-provider.js";
import { buildUserPrompt } from "../../src/triage/prompt.js";

const triage = (title: string, description: string) => deterministicTriage(buildUserPrompt({ ticketId: 1, title, description }));

describe("deterministicTriage (fake provider rules)", () => {
  it.each([
    ["Site down", "The whole dashboard is down for every customer.", "bug", "urgent"],
    ["Double charge", "I was charged twice on my last invoice.", "billing", "high"],
    ["Locked out", "I cannot log in after the password reset.", "account", "high"],
    ["Export broken", "CSV export fails with an error.", "bug", "medium"],
    ["Dark mode", "Please add a dark mode, it would be nice.", "feature_request", "low"],
    ["Hours", "What are your support hours on weekends?", "question", "low"],
  ])("%s -> %s/%s", (title, description, category, priority) => {
    expect(triage(title, description)).toMatchObject({ category, priority });
  });

  it("is deterministic", () => {
    expect(triage("Site down", "Down again.")).toEqual(triage("Site down", "Down again."));
  });
});
