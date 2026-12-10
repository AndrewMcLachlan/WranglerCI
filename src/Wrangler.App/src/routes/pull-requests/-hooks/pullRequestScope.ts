import type { PullRequestModel } from "../../../api";

/** All is every pull request, narrowed by the stored author filter when it has any; mine is what's assigned to you, plus what you opened that nobody is assigned; bots is anything a bot opened. */
export type PullRequestScope = "all" | "mine" | "bots";

export const isPullRequestScope = (value: unknown): value is PullRequestScope =>
  value === "all" || value === "mine" || value === "bots";

const isSameLogin = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const isInScope = (pr: PullRequestModel, scope: PullRequestScope, authors: string[], viewer: string | undefined): boolean => {
  if (scope === "bots") return pr.authorIsBot === true;
  if (scope === "all") return authors.length === 0 || authors.some((a) => isSameLogin(a, pr.author));
  if (!viewer) return false;
  const assignees = pr.assignees ?? [];
  return assignees.length === 0 ? isSameLogin(pr.author, viewer) : assignees.some((a) => isSameLogin(a, viewer));
};
