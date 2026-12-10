import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { mergeWorkflowRun, branchMatch } from "./mergeWorkflowRun";
import { applyPushedPullRequest, isInRepository, isSamePullRequest, type PushedPullRequest } from "./mergePullRequest";
import { findPullRequests, gitHubLagMs, patchPullRequests, pullRequestsKey, refetchPullRequests, refreshPullRequestStatuses, settledPullRequests } from "./pullRequestCache";
import { createPullRequestStatusQueue } from "./pullRequestStatusQueue";
import { withoutGatesForRun } from "./gateStatus";
import { createStreamRefresher } from "./streamRefresher";
import { createReconnectTracker, createStreamWatchdog, isSilent, reopenDelayFor, silenceTimeoutFor, STREAM_BACKED_QUERY_KEYS } from "./streamReconnect";
import type { DeploymentGateModel, PullRequestModel, RepositoryModel, WorkflowRunModel } from "../api";

const attentionRefetchDelayMs = 15_000;

interface GitHubEvent {
  type: string;
  action?: string;
  owner: string;
  repo: string;
  workflowId?: number;
  runId?: number;
  pullRequestNumber?: number;
  // Present on check_run and check_suite deliveries.
  headSha?: string;
  deliveryId?: string;
  // Present on workflow_run deliveries — the full run, pushed straight into
  // the dashboard caches (see handleWorkflowRun) instead of triggering a
  // GitHub refetch.
  run?: WorkflowRunModel;
  // Present on pull_request deliveries — everything but checks and mergeability
  // (see applyPushedPullRequest).
  pullRequest?: PushedPullRequest;
}

export const useGitHubEventStream = (enabled: boolean = true) => {
  const queryClient = useQueryClient();
  const [connection, setConnection] = useState(0);
  // A ref, not state: resetting this must not re-run the effect, or proving the
  // stream healthy would tear down the very connection that proved it.
  const silentRebuildsRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;

    const source = new EventSource("/api/events/stream", { withCredentials: true });
    const statuses = createPullRequestStatusQueue(async (pullRequests) =>
      settledPullRequests(pullRequests, await refreshPullRequestStatuses(queryClient, pullRequests)));
    const gates = createStreamRefresher(queryClient, ["gates"]);
    // The header's bell keeps the feed on screen everywhere, and each refetch fans out across every opted-in repo.
    const attention = createStreamRefresher(queryClient, ["attention"], attentionRefetchDelayMs);

    let rebuilt = false;
    let reopenTimer: ReturnType<typeof setTimeout> | undefined;
    let lastActivityAt = Date.now();

    // Rebuilding is what recovers a dead connection: the reopened stream
    // resyncs the caches through the reconnect tracker below.
    const rebuild = () => {
      if (rebuilt) return;
      rebuilt = true;
      silentRebuildsRef.current += 1;
      source.close();
      setConnection((generation) => generation + 1);
    };

    // A connection that dies without erroring still reports OPEN, so silence is
    // the only evidence.
    const watchdog = createStreamWatchdog(rebuild, silenceTimeoutFor(silentRebuildsRef.current));

    const recordActivity = () => {
      silentRebuildsRef.current = 0;
      lastActivityAt = Date.now();
      watchdog.recordActivity();
    };

    const checkOnResume = () => {
      if (document.visibilityState === "hidden") return;
      if (source.readyState === EventSource.CLOSED || isSilent(lastActivityAt)) rebuild();
    };

    // Merges the pushed run into every cached getWorkflows variant (one per
    // branch-filter combination) and, if present, the drill-down
    // getWorkflowRuns cache for that specific workflow. No refetch.
    const handleWorkflowRun = (evt: GitHubEvent) => {
      const run = evt.run;
      if (!run) return;

      for (const query of queryClient.getQueryCache().findAll({ queryKey: ["getWorkflows"] })) {
        queryClient.setQueryData<RepositoryModel[]>(query.queryKey, (data) =>
          data ? mergeWorkflowRun(data, evt.owner, evt.repo, run) : data);
      }

      for (const query of queryClient.getQueryCache().findAll({ queryKey: ["getWorkflowRuns", evt.owner, evt.repo] })) {
        // Ids come through as number or string depending on the path; compare
        // them as text so a type difference cannot drop the update.
        const workflowId = query.queryKey[3] as number | string | undefined;
        if (String(workflowId) !== String(run.workflowId)) continue;
        const branchFilter = (query.queryKey[4] as string[] | undefined) ?? [];
        if (!branchMatch(run.headBranch, branchFilter)) continue;

        queryClient.setQueryData<WorkflowRunModel[]>(query.queryKey, (data) => {
          if (!Array.isArray(data)) return data;
          const existingIndex = data.findIndex((r) => r.id === run.id);
          if (existingIndex !== -1) return data.map((r, i) => (i === existingIndex ? run : r));
          return [run, ...data];
        });
      }

      if (run.status === "completed") {
        queryClient.setQueriesData<DeploymentGateModel[]>({ queryKey: ["gates"] }, (data) =>
          data ? withoutGatesForRun(data, run.id) : data);
      }
    };

    const isInRepo = (pr: PullRequestModel, evt: GitHubEvent) => isInRepository(pr, evt.owner, evt.repo);

    // The delivery updates the list at once; its checks and mergeability are read
    // after GitHub has had time to catch up with it.
    const handlePullRequest = (evt: GitHubEvent) => {
      const pushed = evt.pullRequest;
      if (!pushed) return;

      patchPullRequests(queryClient, (prs, repositories) => applyPushedPullRequest(prs, pushed, repositories));

      if (pushed.state === "open") {
        statuses.schedule(findPullRequests(queryClient, (pr) => isSamePullRequest(pr, pushed)), gitHubLagMs);
      } else if (pushed.merged) {
        // Moving the base branch can put every other pull request behind or in conflict, and GitHub sends no event for that.
        statuses.schedule(findPullRequests(queryClient, (pr) => isInRepo(pr, evt)), gitHubLagMs);
      }
    };

    const handleReview = (evt: GitHubEvent) =>
      statuses.schedule(findPullRequests(queryClient, (pr) => isInRepo(pr, evt) && String(pr.number) === String(evt.pullRequestNumber)));

    const handleCheck = (evt: GitHubEvent) =>
      statuses.schedule(findPullRequests(queryClient, (pr) => isInRepo(pr, evt) && pr.headSha === evt.headSha));

    // A run pausing at a gate sends no workflow_run, so a requested review is
    // the only news of a new gate.
    const handleDeploymentReview = (evt: GitHubEvent) => {
      if (evt.action === "requested") {
        gates.schedule();
        return;
      }
      if (evt.runId === undefined) return;
      const runId = evt.runId;
      queryClient.setQueriesData<DeploymentGateModel[]>({ queryKey: ["gates"] }, (data) =>
        data ? withoutGatesForRun(data, runId) : data);
    };

    const handle = (rawEvent: MessageEvent) => {
      recordActivity();

      let parsed: GitHubEvent;
      try {
        parsed = JSON.parse(rawEvent.data);
      } catch {
        return;
      }

      switch (parsed.type) {
        case "workflow_run":
          handleWorkflowRun(parsed);
          if (parsed.run?.status === "completed") attention.schedule();
          break;
        case "pull_request":
          handlePullRequest(parsed);
          attention.schedule();
          break;
        case "pull_request_review":
          handleReview(parsed);
          attention.schedule();
          break;
        case "check_run":
        case "check_suite":
          handleCheck(parsed);
          break;
        case "deployment_review":
          handleDeploymentReview(parsed);
          break;
      }
    };

    // The stream carries no `id:` field and the broadcaster keeps no buffer, so
    // there is no Last-Event-ID replay: anything delivered while the connection
    // was down is lost for good. EventSource reconnects silently, so without this
    // the gap would leave the caches stale indefinitely — which is what makes the
    // long staleTimes on the stream-backed queries safe.
    const reconnect = createReconnectTracker(connection > 0);

    source.onerror = () => {
      reconnect.onError();
      // EventSource stops retrying for good once a response isn't a stream (a
      // 502 while the API restarts), so a closed source must be reopened here.
      if (source.readyState !== EventSource.CLOSED || reopenTimer) return;
      watchdog.stop();
      reopenTimer = setTimeout(rebuild, reopenDelayFor(silentRebuildsRef.current));
    };
    source.onopen = () => {
      // Restarts the countdown but does not clear the backoff: a proxy can
      // accept the connection and still swallow every byte of the body, and
      // only delivered data proves otherwise.
      lastActivityAt = Date.now();
      watchdog.recordActivity();
      if (!reconnect.onOpen()) return;
      for (const queryKey of STREAM_BACKED_QUERY_KEYS) {
        if (queryKey[0] === pullRequestsKey) refetchPullRequests(queryClient);
        else queryClient.invalidateQueries({ queryKey });
      }
    };

    for (const type of ["workflow_run", "check_run", "check_suite", "pull_request", "pull_request_review", "deployment_review"]) {
      source.addEventListener(type, handle);
    }

    // The server's heartbeat is the only traffic on an idle stream, so it is
    // what proves the connection is still alive.
    source.addEventListener("heartbeat", recordActivity);

    window.addEventListener("online", checkOnResume);
    document.addEventListener("visibilitychange", checkOnResume);

    return () => {
      window.removeEventListener("online", checkOnResume);
      document.removeEventListener("visibilitychange", checkOnResume);
      clearTimeout(reopenTimer);
      watchdog.stop();
      source.removeEventListener("heartbeat", recordActivity);
      source.close();
      statuses.dispose();
      gates.dispose();
      attention.dispose();
    };
  }, [enabled, queryClient, connection]);
};
