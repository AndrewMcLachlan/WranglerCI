import type { Query, QueryClient } from "@tanstack/react-query";
import { postPullRequestsStatuses, type PullRequestModel, type PullRequestStatusModel } from "../api";
import { applyPullRequestStatus, isMergeStatePending, isSamePullRequest, type RepositoryRef } from "./mergePullRequest";

/**
 * The one cached list of open pull requests. Every tab is a filter over it, and
 * stream events patch it wherever you are in the app.
 */
export const pullRequestsKey = "pullRequests";

export const pullRequestsQueryKey = (repositories: RepositoryRef[]) => [pullRequestsKey, repositories] as const;

export type PullRequestPatch = (prs: PullRequestModel[], repositories: RepositoryRef[]) => PullRequestModel[];

export interface PullRequestReference {
  owner: string;
  repo: string;
  number: number | string;
}

/** How far GitHub's API can trail the event that announced a change. */
export const gitHubLagMs = 10_000;

const journalLifetimeMs = 5 * 60 * 1000;

/**
 * Remembers recent patches, so a list whose fetch began before them can have
 * them applied on arrival. Without it a slow fetch undoes what changed meanwhile.
 */
export const createPatchJournal = () => {
  let entries: { validUntil: number; patch: PullRequestPatch }[] = [];

  return {
    /** `lagMs` is how long GitHub may go on returning the state from before the patch. */
    record(patch: PullRequestPatch, lagMs: number) {
      const now = Date.now();
      entries = [...entries.filter((e) => now - e.validUntil < journalLifetimeMs), { validUntil: now + lagMs, patch }];
    },
    replay: (prs: PullRequestModel[], repositories: RepositoryRef[], fetchStartedAt: number) =>
      entries.filter((e) => e.validUntil >= fetchStartedAt).reduce((list, e) => e.patch(list, repositories), prs),
  };
};

const journal = createPatchJournal();

export const replayPatches = journal.replay;

const pullRequestQueries = (queryClient: QueryClient) =>
  queryClient.getQueryCache().findAll({ queryKey: [pullRequestsKey] }) as unknown as Query<PullRequestModel[]>[];

const listOf = (query: Query<PullRequestModel[]>) => (Array.isArray(query.state.data) ? query.state.data : []);

/** Changes the cached list in place, and any list being fetched right now once it arrives. */
export const patchPullRequests = (queryClient: QueryClient, patch: PullRequestPatch, lagMs: number = gitHubLagMs) => {
  journal.record(patch, lagMs);

  for (const query of pullRequestQueries(queryClient)) {
    const current = query.state.data;
    if (!Array.isArray(current)) continue;
    const next = patch(current, query.queryKey[1] as RepositoryRef[]);
    if (next === current) continue;

    const { dataUpdatedAt, isInvalidated } = query.state;
    // Must keep the fetch time and staleness: a patch that reset them would hold off the full refetch forever on a busy repository.
    queryClient.setQueryData(query.queryKey, next, { updatedAt: dataUpdatedAt });
    if (isInvalidated) query.invalidate();
  }
};

/** The cached pull requests that match, once each. */
export const findPullRequests = (queryClient: QueryClient, predicate: (pr: PullRequestModel) => boolean): PullRequestReference[] => {
  const found: PullRequestModel[] = [];
  for (const pr of pullRequestQueries(queryClient).flatMap(listOf)) {
    if (predicate(pr) && !found.some((f) => isSamePullRequest(f, pr))) found.push(pr);
  }
  return found.map((pr) => ({ owner: pr.repositoryOwner, repo: pr.repositoryName, number: pr.number }));
};

/** Reads the given pull requests' checks and mergeability and patches them in. Returns what GitHub reported. */
export const refreshPullRequestStatuses = async (queryClient: QueryClient, pullRequests: PullRequestReference[]): Promise<PullRequestStatusModel[]> => {
  const { data } = await postPullRequestsStatuses({ body: { pullRequests }, throwOnError: true });
  patchPullRequests(queryClient, (prs) => data.reduce(applyPullRequestStatus, prs), 0);
  return data;
};

/** The given pull requests whose status is settled, out of those GitHub reported. */
export const settledPullRequests = (pullRequests: PullRequestReference[], statuses: PullRequestStatusModel[]): PullRequestReference[] =>
  pullRequests.filter((pr) => statuses.some((s) =>
    s.repositoryOwner === pr.owner && s.repositoryName === pr.repo && String(s.number) === String(pr.number) && !(s.isOpen && isMergeStatePending(s))));

/** Refetches the whole list, on screen or not: after a gap in the stream nothing else says what changed. */
export const refetchPullRequests = (queryClient: QueryClient) => {
  queryClient.invalidateQueries({ queryKey: [pullRequestsKey], refetchType: "none" });
  const queries = pullRequestQueries(queryClient);
  const query = queries.find((q) => q.isActive()) ?? queries.sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)[0];
  if (query?.options.queryFn) queryClient.refetchQueries({ queryKey: query.queryKey, exact: true, type: "all" });
};
