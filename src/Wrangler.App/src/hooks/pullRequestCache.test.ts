import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { PullRequestModel, PullRequestStatusModel } from "../api";
import { createPatchJournal, findPullRequests, gitHubLagMs, patchPullRequests, pullRequestsQueryKey, refetchPullRequests, settledPullRequests } from "./pullRequestCache";

const key = pullRequestsQueryKey([{ owner: "acme", name: "widget" }]);
const pr = (number: number) => ({ number, headSha: `sha-${number}`, repositoryOwner: "acme", repositoryName: "widget" }) as PullRequestModel;
const without = (number: number) => (prs: PullRequestModel[]) => prs.filter((p) => p.number !== number);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => vi.useRealTimers());

describe("patchPullRequests", () => {
  it("changes the list without making it look freshly fetched", () => {
    const client = new QueryClient();
    client.setQueryData(key, [pr(1), pr(2)]);
    client.invalidateQueries({ queryKey: key });
    vi.setSystemTime(2_000_000);

    patchPullRequests(client, without(1));

    const state = client.getQueryState(key)!;
    expect(client.getQueryData(key)).toEqual([pr(2)]);
    expect(state.dataUpdatedAt).toBe(1_000_000);
    expect(state.isInvalidated).toBe(true);
  });
});

describe("createPatchJournal", () => {
  it("reapplies a change that landed while the list was being fetched", () => {
    const journal = createPatchJournal();
    const startedAt = Date.now();
    vi.advanceTimersByTime(5000);
    journal.record(without(1), 0);

    expect(journal.replay([pr(1), pr(2)], [], startedAt)).toEqual([pr(2)]);
  });

  it("reapplies a change GitHub may not have caught up with when the fetch began", () => {
    const journal = createPatchJournal();
    journal.record(without(1), gitHubLagMs);
    vi.advanceTimersByTime(gitHubLagMs - 1);

    expect(journal.replay([pr(1)], [], Date.now())).toEqual([]);
  });

  it("leaves a later fetch alone", () => {
    const journal = createPatchJournal();
    journal.record(without(1), gitHubLagMs);
    vi.advanceTimersByTime(gitHubLagMs + 1);

    expect(journal.replay([pr(1)], [], Date.now())).toEqual([pr(1)]);
  });
});

describe("findPullRequests", () => {
  it("finds each match once across cached lists", () => {
    const client = new QueryClient();
    client.setQueryData(key, [pr(1), pr(2)]);
    client.setQueryData(pullRequestsQueryKey([]), [pr(1)]);

    expect(findPullRequests(client, (p) => p.headSha === "sha-1")).toEqual([{ owner: "acme", repo: "widget", number: 1 }]);
  });
});

describe("settledPullRequests", () => {
  const ref = (number: number) => ({ owner: "acme", repo: "widget", number });
  const status = (number: number, overrides: Partial<PullRequestStatusModel>) =>
    ({ repositoryOwner: "acme", repositoryName: "widget", number, isOpen: true, mergeState: "Clean", ...overrides }) as PullRequestStatusModel;

  it("leaves out those GitHub didn't report or is still working out", () => {
    const statuses = [status(1, {}), status(2, { mergeState: "Unknown" }), status(3, { isOpen: false, mergeState: "Unknown" })];

    expect(settledPullRequests([ref(1), ref(2), ref(3), ref(4)], statuses)).toEqual([ref(1), ref(3)]);
  });
});

describe("refetchPullRequests", () => {
  it("refetches the list even when its page isn't open", async () => {
    const client = new QueryClient();
    let fetches = 0;
    await client.prefetchQuery({ queryKey: key, queryFn: async () => { fetches++; return []; } });

    refetchPullRequests(client);
    await vi.advanceTimersByTimeAsync(0);

    expect(fetches).toBe(2);
  });
});
