import type { MergeBlocker, PullRequestLabel, PullRequestModel, PullRequestStatusModel } from "../api";

// What a pull_request webhook delivery carries, mirroring the backend's
// PullRequestEventData record (camelCase over the wire). Checks and mergeability
// come separately, as a PullRequestStatusModel.
export interface PushedPullRequest {
  id: number;
  number: number;
  nodeId: string;
  title: string;
  author: string;
  authorIsBot: boolean;
  assignees: string[];
  labels: PullRequestLabel[];
  repositoryOwner: string;
  repositoryName: string;
  htmlUrl: string;
  headSha: string;
  headRef: string;
  createdAt: string;
  updatedAt: string;
  state: string;
  merged: boolean;
  draft: boolean;
  autoMerge: boolean;
}

export interface RepositoryRef {
  owner: string;
  name: string;
}

interface PullRequestIdentity {
  repositoryOwner: string;
  repositoryName: string;
  number: number | string;
}

const isSameText = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const isInRepository = (pr: PullRequestModel, owner: string, name: string): boolean =>
  isSameText(pr.repositoryOwner, owner) && isSameText(pr.repositoryName, name);

// Numbers come through as number or string depending on the path, so they compare as text.
export const isSamePullRequest = (pr: PullRequestModel, other: PullRequestIdentity): boolean =>
  String(pr.number) === String(other.number) && isInRepository(pr, other.repositoryOwner, other.repositoryName);

/**
 * Applies a pull_request delivery to the open pull requests: adds one that has
 * opened, updates one already listed and drops one that has closed. Returns the
 * same array when nothing changes.
 */
export const applyPushedPullRequest = (prs: PullRequestModel[], pushed: PushedPullRequest, repositories: RepositoryRef[]): PullRequestModel[] => {
  const index = prs.findIndex((pr) => isSamePullRequest(pr, pushed));

  if (pushed.state !== "open") return index === -1 ? prs : prs.filter((_, i) => i !== index);

  if (index !== -1) return prs.map((pr, i) => (i === index ? withPushed(pr, pushed) : pr));

  const isListed = repositories.some((r) => isSameText(r.owner, pushed.repositoryOwner) && isSameText(r.name, pushed.repositoryName));
  return isListed ? insertNewestFirst(prs, pushed) : prs;
};

const withPushed = (pr: PullRequestModel, pushed: PushedPullRequest): PullRequestModel => ({
  ...pr,
  title: pushed.title,
  author: pushed.author,
  authorIsBot: pushed.authorIsBot,
  assignees: pushed.assignees,
  labels: pushed.labels,
  htmlUrl: pushed.htmlUrl,
  headSha: pushed.headSha,
  headRef: pushed.headRef,
  updatedAt: pushed.updatedAt,
  // The old commit's result says nothing about a new one.
  checkStatus: pr.headSha === pushed.headSha ? pr.checkStatus : "Pending",
  blockers: withDraft(pr.blockers ?? [], pushed.draft),
  autoMerge: pushed.autoMerge,
});

// The list is grouped by repository, newest first, as the server returns it.
const insertNewestFirst = (prs: PullRequestModel[], pushed: PushedPullRequest): PullRequestModel[] => {
  const added: PullRequestModel = {
    id: pushed.id,
    number: pushed.number,
    nodeId: pushed.nodeId,
    title: pushed.title,
    author: pushed.author,
    authorIsBot: pushed.authorIsBot,
    assignees: pushed.assignees,
    labels: pushed.labels,
    repositoryOwner: pushed.repositoryOwner,
    repositoryName: pushed.repositoryName,
    htmlUrl: pushed.htmlUrl,
    headSha: pushed.headSha,
    headRef: pushed.headRef,
    createdAt: pushed.createdAt,
    updatedAt: pushed.updatedAt,
    checkStatus: "Pending",
    blockers: withDraft([], pushed.draft),
    autoMerge: pushed.autoMerge,
  };

  const isSibling = (pr: PullRequestModel) => isInRepository(pr, pushed.repositoryOwner, pushed.repositoryName);
  const olderSibling = prs.findIndex((pr) => isSibling(pr) && Date.parse(pr.createdAt) < Date.parse(pushed.createdAt));
  const afterSiblings = prs.reduce((end, pr, i) => (isSibling(pr) ? i + 1 : end), prs.length);
  const index = olderSibling !== -1 ? olderSibling : afterSiblings;
  return [...prs.slice(0, index), added, ...prs.slice(index)];
};

/** Whether GitHub is still working out if the pull request can merge, which it does only once asked. */
export const isMergeStatePending = (status: PullRequestStatusModel): boolean => status.mergeState === "Unknown";

/** Applies a freshly read status, dropping the pull request if it is no longer open. */
export const applyPullRequestStatus = (prs: PullRequestModel[], status: PullRequestStatusModel): PullRequestModel[] => {
  const index = prs.findIndex((pr) => isSamePullRequest(pr, status));
  if (index === -1) return prs;
  if (!status.isOpen) return prs.filter((_, i) => i !== index);

  const { checkStatus, unresolvedThreads, reviewDecision, autoMerge } = status;
  const merge = isMergeStatePending(status) ? {} : { mergeState: status.mergeState, blockers: status.blockers };
  return prs.map((pr, i) => (i === index ? { ...pr, checkStatus, unresolvedThreads, reviewDecision, autoMerge, ...merge } : pr));
};

const withDraft = (blockers: MergeBlocker[], draft: boolean): MergeBlocker[] => {
  if (draft === blockers.includes("Draft")) return blockers;
  return draft ? ["Draft", ...blockers] : blockers.filter((b) => b !== "Draft");
};
