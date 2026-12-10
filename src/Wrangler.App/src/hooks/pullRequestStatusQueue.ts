import type { PullRequestReference } from "./pullRequestCache";

/** How soon a pull request's status is read after an event about it. */
export const statusDelayMs = 2000;

/** The longest a steady run of events about one pull request can put that off. */
export const maxStatusDelayMs = 10_000;

/** The shortest gap between two reads, whatever the events. */
export const minReadGapMs = 5000;

/** How long to wait before asking again about a status that wasn't settled, or couldn't be read. */
export const retryDelayMs = 15_000;

const maxAttempts = 3;

interface Pending {
  pullRequest: PullRequestReference;
  firstQueuedAt: number;
  dueAt: number;
  attempts: number;
}

const keyOf = (pr: PullRequestReference) => `${pr.owner}/${pr.repo}#${pr.number}`.toLowerCase();

/**
 * Collects the pull requests that events say have changed and reads their
 * statuses in batches, one batch at a time. `read` returns the ones whose status
 * is settled; the rest are asked about again, a limited number of times.
 */
export const createPullRequestStatusQueue = (read: (pullRequests: PullRequestReference[]) => Promise<PullRequestReference[]>) => {
  const pending = new Map<string, Pending>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextReadAt = 0;
  let isReading = false;
  let isDisposed = false;

  const arm = () => {
    clearTimeout(timer);
    timer = undefined;
    if (isReading || isDisposed || pending.size === 0) return;
    const dueAt = Math.max(nextReadAt, Math.min(...[...pending.values()].map((p) => p.dueAt)));
    timer = setTimeout(run, Math.max(0, dueAt - Date.now()));
  };

  const run = async () => {
    const now = Date.now();
    const batch = [...pending.values()].filter((p) => p.dueAt <= now);
    if (batch.length === 0) {
      arm();
      return;
    }
    for (const { pullRequest } of batch) pending.delete(keyOf(pullRequest));

    isReading = true;
    let settled: PullRequestReference[] = [];
    try {
      settled = await read(batch.map((p) => p.pullRequest));
    } catch {
      // Everything in the batch is retried below.
    }
    isReading = false;
    if (isDisposed) return;
    nextReadAt = Date.now() + minReadGapMs;

    const settledKeys = new Set(settled.map(keyOf));
    for (const { pullRequest, attempts } of batch) {
      const key = keyOf(pullRequest);
      if (settledKeys.has(key) || pending.has(key) || attempts + 1 >= maxAttempts) continue;
      const retryAt = Date.now() + retryDelayMs;
      pending.set(key, { pullRequest, firstQueuedAt: retryAt, dueAt: retryAt, attempts: attempts + 1 });
    }
    arm();
  };

  return {
    schedule(pullRequests: PullRequestReference[], delayMs: number = statusDelayMs) {
      const now = Date.now();
      for (const pullRequest of pullRequests) {
        const key = keyOf(pullRequest);
        const queued = pending.get(key);
        // A queued retry gives way to the new event's own timing.
        const existing = queued && queued.attempts === 0 ? queued : undefined;
        const firstQueuedAt = existing?.firstQueuedAt ?? now;
        const dueAt = Math.min(firstQueuedAt + maxStatusDelayMs, Math.max(existing?.dueAt ?? 0, now + delayMs));
        pending.set(key, { pullRequest, firstQueuedAt, dueAt, attempts: 0 });
      }
      arm();
    },
    dispose() {
      isDisposed = true;
      clearTimeout(timer);
      pending.clear();
    },
  };
};
