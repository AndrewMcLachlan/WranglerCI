import { describe, it, expect } from "vitest";
import { applyPullRequestStatus, applyPushedPullRequest, isSamePullRequest, type PushedPullRequest } from "./mergePullRequest";
import type { PullRequestModel, PullRequestStatusModel } from "../api";

const makePr = (overrides: Partial<PullRequestModel> = {}): PullRequestModel => ({
  id: 1,
  number: 42,
  nodeId: "pr-node-1",
  title: "Original title",
  author: "octocat",
  repositoryOwner: "acme",
  repositoryName: "widget",
  htmlUrl: "https://github.com/acme/widget/pull/42",
  headSha: "aaa111",
  headRef: "feature/original",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  checkStatus: "Pending",
  blockers: [],
  labels: [{ name: "bug", color: "ff0000" }],
  ...overrides,
});

const makePushed = (overrides: Partial<PushedPullRequest> = {}): PushedPullRequest => ({
  id: 1,
  number: 42,
  nodeId: "pr-node-1",
  title: "Updated title",
  author: "octocat",
  repositoryOwner: "acme",
  repositoryName: "widget",
  htmlUrl: "https://github.com/acme/widget/pull/42",
  headSha: "bbb222",
  headRef: "feature/updated",
  authorIsBot: false,
  assignees: ["ada"],
  labels: [{ name: "urgent", color: "0000ff" }],
  merged: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  state: "open",
  draft: false,
  autoMerge: false,
  ...overrides,
});

const makeStatus = (overrides: Partial<PullRequestStatusModel> = {}): PullRequestStatusModel => ({
  repositoryOwner: "acme",
  repositoryName: "widget",
  number: 42,
  isOpen: true,
  checkStatus: "Success",
  unresolvedThreads: 0,
  reviewDecision: "Approved",
  mergeState: "Clean",
  blockers: [],
  autoMerge: false,
  ...overrides,
});

const repositories = [{ owner: "Acme", name: "Widget" }];

describe("isSamePullRequest", () => {
  it("matches number and repository, whatever the case or number type", () => {
    expect(isSamePullRequest(makePr({ number: "42", repositoryOwner: "ACME" }), makePushed())).toBe(true);
  });

  it("does not match the same number in a different repository", () => {
    expect(isSamePullRequest(makePr(), makePushed({ repositoryName: "gadget" }))).toBe(false);
  });
});

describe("applyPushedPullRequest", () => {
  it("updates a listed pull request and leaves the others alone", () => {
    const sibling = makePr({ id: 2, number: 7 });

    const [updated, untouched] = applyPushedPullRequest([makePr(), sibling], makePushed(), repositories);

    expect(updated).toMatchObject({ title: "Updated title", headSha: "bbb222", headRef: "feature/updated", assignees: ["ada"], labels: [{ name: "urgent", color: "0000ff" }], updatedAt: "2026-01-02T00:00:00Z" });
    expect(untouched).toBe(sibling);
  });

  it("keeps the check result until a new commit makes it meaningless", () => {
    const prs = [makePr({ checkStatus: "Success" })];

    expect(applyPushedPullRequest(prs, makePushed({ headSha: "aaa111" }), repositories)[0].checkStatus).toBe("Success");
    expect(applyPushedPullRequest(prs, makePushed({ headSha: "bbb222" }), repositories)[0].checkStatus).toBe("Pending");
  });

  it("takes draft and auto-merge from the delivery", () => {
    const [drafted] = applyPushedPullRequest([makePr({ blockers: ["Conflict"] })], makePushed({ draft: true, autoMerge: true }), repositories);
    const [readied] = applyPushedPullRequest([makePr({ blockers: ["Draft", "Conflict"] })], makePushed(), repositories);

    expect(drafted).toMatchObject({ blockers: ["Draft", "Conflict"], autoMerge: true });
    expect(readied.blockers).toEqual(["Conflict"]);
  });

  it("removes a closed pull request", () => {
    const sibling = makePr({ id: 2, number: 7 });

    expect(applyPushedPullRequest([makePr(), sibling], makePushed({ state: "closed" }), repositories)).toEqual([sibling]);
  });

  it("returns the same list when a closed pull request wasn't in it", () => {
    const prs = [makePr()];

    expect(applyPushedPullRequest(prs, makePushed({ number: 999, state: "closed" }), repositories)).toBe(prs);
  });

  it("adds a new pull request to its repository's group, newest first", () => {
    const other = makePr({ id: 3, number: 3, repositoryName: "gadget" });
    const newer = makePr({ id: 4, number: 50, createdAt: "2026-03-01T00:00:00Z" });
    const older = makePr({ id: 5, number: 10, createdAt: "2026-01-01T00:00:00Z" });
    const numbers = (prs: PullRequestModel[], createdAt: string) => applyPushedPullRequest(prs, makePushed({ createdAt }), repositories).map((pr) => pr.number);

    expect(numbers([newer, older, other], "2026-02-01T00:00:00Z")).toEqual([50, 42, 10, 3]);
    expect(numbers([newer, older, other], "2025-12-01T00:00:00Z")).toEqual([50, 10, 42, 3]);
    expect(numbers([other], "2026-02-01T00:00:00Z")).toEqual([3, 42]);
    expect(numbers([], "2026-02-01T00:00:00Z")).toEqual([42]);
  });

  it("ignores a new pull request in a repository the list doesn't cover", () => {
    const prs = [makePr({ number: 7 })];

    expect(applyPushedPullRequest(prs, makePushed({ repositoryName: "gadget" }), repositories)).toBe(prs);
  });
});

describe("applyPullRequestStatus", () => {
  it("updates checks and mergeability", () => {
    const [updated] = applyPullRequestStatus([makePr()], makeStatus({ checkStatus: "Failure", blockers: ["Conflict"], mergeState: "Dirty", autoMerge: true }));

    expect(updated).toMatchObject({ title: "Original title", checkStatus: "Failure", blockers: ["Conflict"], mergeState: "Dirty", autoMerge: true });
  });

  it("keeps the last known blockers while GitHub works out mergeability", () => {
    const [updated] = applyPullRequestStatus([makePr({ blockers: ["Conflict"], mergeState: "Dirty" })], makeStatus({ mergeState: "Unknown" }));

    expect(updated).toMatchObject({ checkStatus: "Success", blockers: ["Conflict"], mergeState: "Dirty" });
  });

  it("removes a pull request that is no longer open", () => {
    expect(applyPullRequestStatus([makePr()], makeStatus({ isOpen: false }))).toEqual([]);
  });

  it("ignores one that isn't listed", () => {
    const prs = [makePr()];

    expect(applyPullRequestStatus(prs, makeStatus({ number: 9 }))).toBe(prs);
  });
});
