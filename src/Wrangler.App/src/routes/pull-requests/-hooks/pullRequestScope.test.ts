import { describe, expect, it } from "vitest";
import type { PullRequestModel } from "../../../api";
import { isInScope } from "./pullRequestScope";

const pr = (author: string, assignees: string[] = [], authorIsBot = false) => ({ author, assignees, authorIsBot }) as PullRequestModel;

describe("isInScope", () => {
  it.each([
    ["your own, unassigned", pr("andrew"), true],
    ["your own, assigned to someone else", pr("andrew", ["octocat"]), false],
    ["your own, assigned to you and someone else", pr("andrew", ["octocat", "ANDREW"]), true],
    ["a bot's, assigned to you", pr("dependabot[bot]", ["andrew"], true), true],
    ["someone else's, unassigned", pr("octocat"), false],
  ])("mine: %s", (_, pullRequest, expected) => {
    expect(isInScope(pullRequest, "mine", ["octocat"], "Andrew")).toBe(expected);
  });

  it("mine is empty until you are known", () => {
    expect(isInScope(pr("andrew"), "mine", [], undefined)).toBe(false);
  });

  it("bots is bot authors only", () => {
    expect(isInScope(pr("dependabot[bot]", [], true), "bots", ["andrew"], "andrew")).toBe(true);
    expect(isInScope(pr("andrew"), "bots", [], "andrew")).toBe(false);
  });

  it("all is narrowed by author, whatever the case", () => {
    expect(isInScope(pr("octocat"), "all", [], "andrew")).toBe(true);
    expect(isInScope(pr("Octocat"), "all", ["octocat"], "andrew")).toBe(true);
    expect(isInScope(pr("andrew"), "all", ["octocat"], "andrew")).toBe(false);
  });
});
