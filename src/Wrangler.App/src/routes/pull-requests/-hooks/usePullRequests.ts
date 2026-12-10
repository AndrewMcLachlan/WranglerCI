import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCurrentUser } from "../../../hooks/useCurrentUser";
import { pullRequestsQueryKey, replayPatches } from "../../../hooks/pullRequestCache";
import type { RepositoryRef } from "../../../hooks/mergePullRequest";
import { useSelectedRepositories } from "../../settings/-hooks/useSelectedRepositories";
import { usePrAuthors } from "./usePrAuthors";
import { isInScope, type PullRequestScope } from "./pullRequestScope";
import { postPullRequests } from "../../../api";

const fullRefetchIntervalMs = 30 * 60 * 1000;

/** What the pull request list fetches, so the cache can be warmed for it. */
export const pullRequestsQueryOptions = (repositories: RepositoryRef[]) => ({
  queryKey: pullRequestsQueryKey(repositories),
  queryFn: async () => {
    const startedAt = Date.now();
    const { data } = await postPullRequests({ body: { repositories }, throwOnError: true });
    return replayPatches(data, repositories, startedAt);
  },
});

/** The open pull requests in one tab. All tabs share one cached list, which stream events keep current. */
export const usePullRequests = (scope: PullRequestScope = "all") => {

  const { data: selectedRepositories } = useSelectedRepositories();
  const { data: authors } = usePrAuthors();
  const { data: currentUser, isLoading: isUserLoading } = useCurrentUser();
  const viewer = currentUser?.login;

  const repositories = selectedRepositories
    .filter(r => r.pullRequests === true)
    .map(r => ({ owner: r.owner, name: r.name }));

  const query = useQuery({
    ...pullRequestsQueryOptions(repositories),
    enabled: repositories.length > 0,
    // The safety net for missed events, counted from the last full fetch because every patch restarts the timer.
    refetchInterval: ({ state }) => Math.max(60_000, state.dataUpdatedAt + fullRefetchIntervalMs - Date.now()),
  });

  const data = useMemo(() => query.data?.filter((pr) => isInScope(pr, scope, authors, viewer)), [query.data, scope, authors, viewer]);

  return { ...query, data, isLoading: query.isLoading || (scope === "mine" && isUserLoading) };
}
